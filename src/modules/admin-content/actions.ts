"use server";

import { revalidatePath } from "next/cache";
import {
  consumeContentAction,
  type ContentActor,
} from "@/lib/actionBudget";
import { invalidateCatalogCache } from "@/lib/cache/catalogCache";
import type { RateLimited } from "@/lib/rateLimit";
import { requireUser } from "@/modules/auth/getCurrentUser";
import { canImportContent } from "@/modules/auth/types";
import {
  createQuizTask,
  deleteQuizTask,
  deleteQuizTasks,
  getQuizTaskById,
  insertGeneratedDrafts,
  publishQuizTask,
  publishQuizTasks,
  updateQuizTask,
  updateQuizTaskDifficulty,
  updateQuizTasksDifficulty,
  updateThemeDifficultyGuide,
} from "./store";
import {
  createThemeLevel,
  deleteThemeLevel,
  moveThemeLevel,
  updateThemeLevel,
} from "./themeLevels";
import {
  createThemeParam,
  deleteThemeParam,
  moveThemeParam,
  updateThemeParam,
} from "./themeParams";
import {
  ADMIN_TASKS_PAGE_SIZE,
  AdminContentError,
  type AdminQuizTask,
} from "./types";
import {
  parseAdminQuizTaskInput,
  parseHintShort,
  parseTaskId,
  parseTaskIds,
  parseTaskParamDrafts,
  parseThemeId,
  parseThemeLevelForm,
  parseThemeLevelUpdate,
  parseThemeParamInput,
  parseThemeParamUpdate,
} from "./validate";
import type { DiscardReasons } from "./generateNotice";
import {
  clampSimilarCount,
  completeLlm,
  GenerateSimilarApiError,
  generateSimilarDrafts,
  llmConfigured,
  readLlmConfig,
  type LlmComplete,
} from "./generateSimilar";

export type SaveQuizTaskActionState =
  | { status: "idle" }
  | { status: "success"; task: AdminQuizTask; mode: "create" | "update" }
  | { status: "error"; code: SaveQuizTaskErrorCode }
  | RateLimited;

export type SaveQuizTaskErrorCode =
  | "invalid_input"
  | "theme_not_found"
  | "not_found"
  | "forbidden"
  | "generic";

export type DeleteQuizTaskActionState =
  | { status: "idle" }
  | { status: "success"; taskId: number }
  | { status: "error"; code: DeleteQuizTaskErrorCode }
  | RateLimited;

export type DeleteQuizTasksActionState =
  | { status: "idle" }
  | { status: "success"; count: number }
  | { status: "error"; code: DeleteQuizTaskErrorCode }
  | RateLimited;

export type UpdateDifficultyResult =
  | { status: "success" }
  | { status: "error"; code: "invalid_input" | "not_found" | "forbidden" | "generic" }
  | RateLimited;

export type BulkDifficultyState =
  | { status: "idle" }
  | { status: "success"; count: number }
  | { status: "error"; code: "invalid_input" | "not_found" | "forbidden" | "generic" }
  | RateLimited;

export type PublishQuizTasksState =
  | { status: "idle" }
  | { status: "success"; count: number }
  | { status: "error"; code: "invalid_input" | "not_found" | "forbidden" | "generic" }
  | RateLimited;

export type DeleteQuizTaskErrorCode =
  | "invalid_input"
  | "not_found"
  | "in_use"
  | "forbidden"
  | "generic";

export type LoadQuizTaskActionState =
  | { status: "idle" }
  | { status: "success"; task: AdminQuizTask }
  | { status: "error"; code: "invalid_input" | "not_found" | "forbidden" | "generic" }
  | RateLimited;

export type GenerateSimilarState =
  | { status: "idle" }
  | { status: "success"; saved: number; discarded: number; reasons: DiscardReasons }
  | {
      status: "error";
      code: "invalid_input" | "not_found" | "forbidden" | "llm" | "llm_api" | "generic";
    }
  | RateLimited;

export type PublishQuizTaskState =
  | { status: "idle" }
  | { status: "success"; taskId: number }
  | { status: "error"; code: "invalid_input" | "not_found" | "forbidden" | "generic" }
  | RateLimited;

function readFormFields(formData: FormData): Record<string, unknown> {
  return {
    taskText: formData.get("taskText"),
    themeId: formData.get("themeId"),
    answer1: formData.get("answer1"),
    answer2: formData.get("answer2"),
    answer3: formData.get("answer3"),
    answer4: formData.get("answer4"),
    rightAnswerN: formData.get("rightAnswerN"),
    comments: formData.get("comments"),
    difficulty: formData.get("difficulty"),
    hintShort: formData.get("hintShort"),
    taskId: formData.get("taskId"),
    count: formData.get("count"),
  };
}

type BudgetFn = (
  user: ContentActor,
  action: string,
) => Promise<{ ok: true } | { ok: false; retryAfterSec: number }>;

async function contentGate(
  deps: { consumeBudget?: BudgetFn },
  user: { id: number; role: string; realRole?: string },
  action: string,
): Promise<RateLimited | null> {
  if (!deps.consumeBudget) return null;
  const verdict = await deps.consumeBudget(
    { id: user.id, role: user.role, realRole: user.realRole },
    action,
  );
  if (!verdict.ok) {
    return { status: "rate_limited", retryAfterSec: verdict.retryAfterSec };
  }
  return null;
}

function mapSaveError(error: AdminContentError): SaveQuizTaskErrorCode {
  switch (error.code) {
    case "invalid_input":
    case "theme_not_found":
    case "not_found":
    case "forbidden":
      return error.code;
    default:
      return "generic";
  }
}

function mapDeleteError(error: AdminContentError): DeleteQuizTaskErrorCode {
  switch (error.code) {
    case "invalid_input":
    case "not_found":
    case "in_use":
    case "forbidden":
      return error.code;
    default:
      return "generic";
  }
}

type BustCaches = {
  invalidateCatalogCache: typeof invalidateCatalogCache;
  revalidatePath: typeof revalidatePath;
};

function bustCaches(deps: BustCaches) {
  deps.invalidateCatalogCache();
  deps.revalidatePath("/");
  deps.revalidatePath("/problems");
  deps.revalidatePath("/tasks");
  deps.revalidatePath("/tasks", "layout");
  deps.revalidatePath("/topic");
  deps.revalidatePath("/assign");
}

type SaveDeps = {
  requireUser: typeof requireUser;
  createQuizTask: typeof createQuizTask;
  updateQuizTask: typeof updateQuizTask;
  revalidatePath: typeof revalidatePath;
  invalidateCatalogCache: typeof invalidateCatalogCache;
  consumeBudget?: BudgetFn;
};

type DifficultyDeps = {
  requireUser: typeof requireUser;
  updateQuizTaskDifficulty: typeof updateQuizTaskDifficulty;
  revalidatePath: typeof revalidatePath;
  invalidateCatalogCache: typeof invalidateCatalogCache;
  consumeBudget?: BudgetFn;
};

type GuideDeps = {
  requireUser: typeof requireUser;
  updateThemeDifficultyGuide: typeof updateThemeDifficultyGuide;
  revalidatePath: typeof revalidatePath;
  invalidateCatalogCache: typeof invalidateCatalogCache;
  consumeBudget?: BudgetFn;
};

type DeleteDeps = {
  requireUser: typeof requireUser;
  deleteQuizTask: typeof deleteQuizTask;
  revalidatePath: typeof revalidatePath;
  invalidateCatalogCache: typeof invalidateCatalogCache;
  consumeBudget?: BudgetFn;
};

type DeleteManyDeps = {
  requireUser: typeof requireUser;
  deleteQuizTasks: typeof deleteQuizTasks;
  revalidatePath: typeof revalidatePath;
  invalidateCatalogCache: typeof invalidateCatalogCache;
  consumeBudget?: BudgetFn;
};

type LoadDeps = {
  requireUser: typeof requireUser;
  getQuizTaskById: typeof getQuizTaskById;
  consumeBudget?: BudgetFn;
};

export async function saveQuizTaskAction(
  _prev: SaveQuizTaskActionState,
  formData: FormData,
  deps: SaveDeps = {
    requireUser,
    createQuizTask,
    updateQuizTask,
    revalidatePath,
    invalidateCatalogCache,
    consumeBudget: consumeContentAction,
  },
): Promise<SaveQuizTaskActionState> {
  const user = await deps.requireUser();
  if (!canImportContent(user.role)) {
    return { status: "error", code: "forbidden" };
  }
  const limited = await contentGate(deps, user, "saveQuizTask");
  if (limited) return limited;

  try {
    const fields = readFormFields(formData);
    const input = {
      ...parseAdminQuizTaskInput(fields),
      hintShort: parseHintShort(fields.hintShort),
      paramDrafts: parseTaskParamDrafts(formData),
    };
    const rawTaskId = fields.taskId;
    const hasTaskId =
      rawTaskId != null && String(rawTaskId).trim() !== "";

    const task = hasTaskId
      ? await deps.updateQuizTask(parseTaskId(rawTaskId), input)
      : await deps.createQuizTask(input);

    bustCaches(deps);
    return {
      status: "success",
      task,
      mode: hasTaskId ? "update" : "create",
    };
  } catch (error) {
    if (error instanceof AdminContentError) {
      return { status: "error", code: mapSaveError(error) };
    }
    console.error("saveQuizTaskAction failed", error);
    return { status: "error", code: "generic" };
  }
}

export async function updateQuizTaskDifficultyAction(
  taskId: number,
  difficulty: number,
  deps: DifficultyDeps = {
    requireUser,
    updateQuizTaskDifficulty,
    revalidatePath,
    invalidateCatalogCache,
    consumeBudget: consumeContentAction,
  },
): Promise<UpdateDifficultyResult> {
  const user = await deps.requireUser();
  if (!canImportContent(user.role)) {
    return { status: "error", code: "forbidden" };
  }
  const limited = await contentGate(deps, user, "updateQuizTaskDifficulty");
  if (limited) return limited;

  try {
    await deps.updateQuizTaskDifficulty(taskId, difficulty);
    bustCaches(deps);
    return { status: "success" };
  } catch (error) {
    if (error instanceof AdminContentError) {
      const code = mapSaveError(error);
      return {
        status: "error",
        code: code === "theme_not_found" ? "generic" : code,
      };
    }
    console.error("updateQuizTaskDifficultyAction failed", error);
    return { status: "error", code: "generic" };
  }
}

export async function updateThemeDifficultyGuideAction(
  themeId: number,
  guide: string,
  deps: GuideDeps = {
    requireUser,
    updateThemeDifficultyGuide,
    revalidatePath,
    invalidateCatalogCache,
    consumeBudget: consumeContentAction,
  },
): Promise<UpdateDifficultyResult> {
  const user = await deps.requireUser();
  if (!canImportContent(user.role)) {
    return { status: "error", code: "forbidden" };
  }
  const limited = await contentGate(deps, user, "updateThemeDifficultyGuide");
  if (limited) return limited;

  try {
    await deps.updateThemeDifficultyGuide(themeId, guide);
    bustCaches(deps);
    return { status: "success" };
  } catch (error) {
    if (error instanceof AdminContentError) {
      const code = mapSaveError(error);
      return {
        status: "error",
        code: code === "theme_not_found" ? "generic" : code,
      };
    }
    console.error("updateThemeDifficultyGuideAction failed", error);
    return { status: "error", code: "generic" };
  }
}

export async function deleteQuizTaskAction(
  _prev: DeleteQuizTaskActionState,
  formData: FormData,
  deps: DeleteDeps = {
    requireUser,
    deleteQuizTask,
    revalidatePath,
    invalidateCatalogCache,
    consumeBudget: consumeContentAction,
  },
): Promise<DeleteQuizTaskActionState> {
  const user = await deps.requireUser();
  if (!canImportContent(user.role)) {
    return { status: "error", code: "forbidden" };
  }
  const limited = await contentGate(deps, user, "deleteQuizTask");
  if (limited) return limited;

  try {
    const taskId = parseTaskId(formData.get("taskId"));
    await deps.deleteQuizTask(taskId);
    bustCaches(deps);
    return { status: "success", taskId };
  } catch (error) {
    if (error instanceof AdminContentError) {
      return { status: "error", code: mapDeleteError(error) };
    }
    console.error("deleteQuizTaskAction failed", error);
    return { status: "error", code: "generic" };
  }
}

export async function deleteQuizTasksAction(
  _prev: DeleteQuizTasksActionState,
  formData: FormData,
  deps: DeleteManyDeps = {
    requireUser,
    deleteQuizTasks,
    revalidatePath,
    invalidateCatalogCache,
    consumeBudget: consumeContentAction,
  },
): Promise<DeleteQuizTasksActionState> {
  const user = await deps.requireUser();
  if (!canImportContent(user.role)) {
    return { status: "error", code: "forbidden" };
  }
  const limited = await contentGate(deps, user, "deleteQuizTasks");
  if (limited) return limited;

  try {
    const taskIds = parseTaskIds(
      formData.getAll("taskId"),
      ADMIN_TASKS_PAGE_SIZE,
    );
    const count = await deps.deleteQuizTasks(taskIds);
    bustCaches(deps);
    return { status: "success", count };
  } catch (error) {
    if (error instanceof AdminContentError) {
      return { status: "error", code: mapDeleteError(error) };
    }
    console.error("deleteQuizTasksAction failed", error);
    return { status: "error", code: "generic" };
  }
}

/** Loads a full task for the edit form (keeps list payloads slim). */
export async function loadQuizTaskAction(
  _prev: LoadQuizTaskActionState,
  formData: FormData,
  deps: LoadDeps = {
    requireUser,
    getQuizTaskById,
    consumeBudget: consumeContentAction,
  },
): Promise<LoadQuizTaskActionState> {
  const user = await deps.requireUser();
  if (!canImportContent(user.role)) {
    return { status: "error", code: "forbidden" };
  }
  const limited = await contentGate(deps, user, "loadQuizTask");
  if (limited) return limited;

  try {
    const taskId = parseTaskId(formData.get("taskId"));
    const task = await deps.getQuizTaskById(taskId);
    if (!task) {
      return { status: "error", code: "not_found" };
    }
    return { status: "success", task };
  } catch (error) {
    if (error instanceof AdminContentError) {
      return {
        status: "error",
        code: error.code === "invalid_input" ? "invalid_input" : "generic",
      };
    }
    console.error("loadQuizTaskAction failed", error);
    return { status: "error", code: "generic" };
  }
}

export type ThemeParamActionState =
  | { status: "idle" }
  | { status: "success" }
  | { status: "error"; code: ThemeParamActionCode }
  | RateLimited;

export type ThemeParamActionCode =
  | "invalid_input"
  | "theme_not_found"
  | "not_found"
  | "forbidden"
  | "type_locked"
  | "code_taken"
  | "rules_required"
  | "generic";

function mapParamError(error: AdminContentError): ThemeParamActionCode {
  switch (error.code) {
    case "invalid_input":
    case "theme_not_found":
    case "not_found":
    case "forbidden":
    case "type_locked":
    case "code_taken":
    case "rules_required":
      return error.code;
    default:
      return "generic";
  }
}

function readParamForm(formData: FormData): Record<string, unknown> {
  return {
    themeId: formData.get("themeId"),
    paramId: formData.get("paramId"),
    name: formData.get("name"),
    code: formData.get("code"),
    valueType: formData.get("valueType"),
  };
}

type CreateParamDeps = {
  requireUser: typeof requireUser;
  createThemeParam: typeof createThemeParam;
  revalidatePath: typeof revalidatePath;
  invalidateCatalogCache: typeof invalidateCatalogCache;
  consumeBudget?: BudgetFn;
};

type UpdateParamDeps = {
  requireUser: typeof requireUser;
  updateThemeParam: typeof updateThemeParam;
  revalidatePath: typeof revalidatePath;
  invalidateCatalogCache: typeof invalidateCatalogCache;
  consumeBudget?: BudgetFn;
};

type DeleteParamDeps = {
  requireUser: typeof requireUser;
  deleteThemeParam: typeof deleteThemeParam;
  revalidatePath: typeof revalidatePath;
  invalidateCatalogCache: typeof invalidateCatalogCache;
  consumeBudget?: BudgetFn;
};

type MoveParamDeps = {
  requireUser: typeof requireUser;
  moveThemeParam: typeof moveThemeParam;
  revalidatePath: typeof revalidatePath;
  invalidateCatalogCache: typeof invalidateCatalogCache;
  consumeBudget?: BudgetFn;
};

export async function createThemeParamAction(
  _prev: ThemeParamActionState,
  formData: FormData,
  deps: CreateParamDeps = {
    requireUser,
    createThemeParam,
    revalidatePath,
    invalidateCatalogCache,
    consumeBudget: consumeContentAction,
  },
): Promise<ThemeParamActionState> {
  const user = await deps.requireUser();
  if (!canImportContent(user.role)) {
    return { status: "error", code: "forbidden" };
  }
  const limited = await contentGate(deps, user, "createThemeParam");
  if (limited) return limited;

  try {
    await deps.createThemeParam(parseThemeParamInput(readParamForm(formData)));
    bustCaches(deps);
    return { status: "success" };
  } catch (error) {
    if (error instanceof AdminContentError) {
      return { status: "error", code: mapParamError(error) };
    }
    console.error("createThemeParamAction failed", error);
    return { status: "error", code: "generic" };
  }
}

export async function updateThemeParamAction(
  _prev: ThemeParamActionState,
  formData: FormData,
  deps: UpdateParamDeps = {
    requireUser,
    updateThemeParam,
    revalidatePath,
    invalidateCatalogCache,
    consumeBudget: consumeContentAction,
  },
): Promise<ThemeParamActionState> {
  const user = await deps.requireUser();
  if (!canImportContent(user.role)) {
    return { status: "error", code: "forbidden" };
  }
  const limited = await contentGate(deps, user, "updateThemeParam");
  if (limited) return limited;

  try {
    await deps.updateThemeParam(parseThemeParamUpdate(readParamForm(formData)));
    bustCaches(deps);
    return { status: "success" };
  } catch (error) {
    if (error instanceof AdminContentError) {
      return { status: "error", code: mapParamError(error) };
    }
    console.error("updateThemeParamAction failed", error);
    return { status: "error", code: "generic" };
  }
}

export async function deleteThemeParamAction(
  _prev: ThemeParamActionState,
  formData: FormData,
  deps: DeleteParamDeps = {
    requireUser,
    deleteThemeParam,
    revalidatePath,
    invalidateCatalogCache,
    consumeBudget: consumeContentAction,
  },
): Promise<ThemeParamActionState> {
  const user = await deps.requireUser();
  if (!canImportContent(user.role)) {
    return { status: "error", code: "forbidden" };
  }
  const limited = await contentGate(deps, user, "deleteThemeParam");
  if (limited) return limited;

  try {
    const themeId = parseThemeId(formData.get("themeId"));
    const paramId = parseTaskId(formData.get("paramId"));
    await deps.deleteThemeParam(themeId, paramId);
    bustCaches(deps);
    return { status: "success" };
  } catch (error) {
    if (error instanceof AdminContentError) {
      return { status: "error", code: mapParamError(error) };
    }
    console.error("deleteThemeParamAction failed", error);
    return { status: "error", code: "generic" };
  }
}

export async function moveThemeParamAction(
  themeId: number,
  paramId: number,
  direction: "up" | "down",
  deps: MoveParamDeps = {
    requireUser,
    moveThemeParam,
    revalidatePath,
    invalidateCatalogCache,
    consumeBudget: consumeContentAction,
  },
): Promise<ThemeParamActionState> {
  const user = await deps.requireUser();
  if (!canImportContent(user.role)) {
    return { status: "error", code: "forbidden" };
  }
  const limited = await contentGate(deps, user, "moveThemeParam");
  if (limited) return limited;

  try {
    await deps.moveThemeParam(parseThemeId(themeId), parseTaskId(paramId), direction);
    bustCaches(deps);
    return { status: "success" };
  } catch (error) {
    if (error instanceof AdminContentError) {
      return { status: "error", code: mapParamError(error) };
    }
    console.error("moveThemeParamAction failed", error);
    return { status: "error", code: "generic" };
  }
}

export type ThemeLevelActionState = ThemeParamActionState;

type CreateLevelDeps = {
  requireUser: typeof requireUser;
  createThemeLevel: typeof createThemeLevel;
  revalidatePath: typeof revalidatePath;
  invalidateCatalogCache: typeof invalidateCatalogCache;
  consumeBudget?: BudgetFn;
};

type UpdateLevelDeps = {
  requireUser: typeof requireUser;
  updateThemeLevel: typeof updateThemeLevel;
  revalidatePath: typeof revalidatePath;
  invalidateCatalogCache: typeof invalidateCatalogCache;
  consumeBudget?: BudgetFn;
};

type DeleteLevelDeps = {
  requireUser: typeof requireUser;
  deleteThemeLevel: typeof deleteThemeLevel;
  revalidatePath: typeof revalidatePath;
  invalidateCatalogCache: typeof invalidateCatalogCache;
  consumeBudget?: BudgetFn;
};

type MoveLevelDeps = {
  requireUser: typeof requireUser;
  moveThemeLevel: typeof moveThemeLevel;
  revalidatePath: typeof revalidatePath;
  invalidateCatalogCache: typeof invalidateCatalogCache;
  consumeBudget?: BudgetFn;
};

export async function createThemeLevelAction(
  _prev: ThemeLevelActionState,
  formData: FormData,
  deps: CreateLevelDeps = {
    requireUser,
    createThemeLevel,
    revalidatePath,
    invalidateCatalogCache,
    consumeBudget: consumeContentAction,
  },
): Promise<ThemeLevelActionState> {
  const user = await deps.requireUser();
  if (!canImportContent(user.role)) {
    return { status: "error", code: "forbidden" };
  }
  const limited = await contentGate(deps, user, "createThemeLevel");
  if (limited) return limited;
  try {
    await deps.createThemeLevel(parseThemeLevelForm(formData));
    bustCaches(deps);
    return { status: "success" };
  } catch (error) {
    if (error instanceof AdminContentError) {
      return { status: "error", code: mapParamError(error) };
    }
    console.error("createThemeLevelAction failed", error);
    return { status: "error", code: "generic" };
  }
}

export async function updateThemeLevelAction(
  _prev: ThemeLevelActionState,
  formData: FormData,
  deps: UpdateLevelDeps = {
    requireUser,
    updateThemeLevel,
    revalidatePath,
    invalidateCatalogCache,
    consumeBudget: consumeContentAction,
  },
): Promise<ThemeLevelActionState> {
  const user = await deps.requireUser();
  if (!canImportContent(user.role)) {
    return { status: "error", code: "forbidden" };
  }
  const limited = await contentGate(deps, user, "updateThemeLevel");
  if (limited) return limited;
  try {
    await deps.updateThemeLevel(parseThemeLevelUpdate(formData));
    bustCaches(deps);
    return { status: "success" };
  } catch (error) {
    if (error instanceof AdminContentError) {
      return { status: "error", code: mapParamError(error) };
    }
    console.error("updateThemeLevelAction failed", error);
    return { status: "error", code: "generic" };
  }
}

export async function deleteThemeLevelAction(
  _prev: ThemeLevelActionState,
  formData: FormData,
  deps: DeleteLevelDeps = {
    requireUser,
    deleteThemeLevel,
    revalidatePath,
    invalidateCatalogCache,
    consumeBudget: consumeContentAction,
  },
): Promise<ThemeLevelActionState> {
  const user = await deps.requireUser();
  if (!canImportContent(user.role)) {
    return { status: "error", code: "forbidden" };
  }
  const limited = await contentGate(deps, user, "deleteThemeLevel");
  if (limited) return limited;
  try {
    await deps.deleteThemeLevel(
      parseThemeId(formData.get("themeId")),
      parseTaskId(formData.get("levelId")),
    );
    bustCaches(deps);
    return { status: "success" };
  } catch (error) {
    if (error instanceof AdminContentError) {
      return { status: "error", code: mapParamError(error) };
    }
    console.error("deleteThemeLevelAction failed", error);
    return { status: "error", code: "generic" };
  }
}

export async function moveThemeLevelAction(
  themeId: number,
  levelId: number,
  direction: "up" | "down",
  deps: MoveLevelDeps = {
    requireUser,
    moveThemeLevel,
    revalidatePath,
    invalidateCatalogCache,
    consumeBudget: consumeContentAction,
  },
): Promise<ThemeLevelActionState> {
  const user = await deps.requireUser();
  if (!canImportContent(user.role)) {
    return { status: "error", code: "forbidden" };
  }
  const limited = await contentGate(deps, user, "moveThemeLevel");
  if (limited) return limited;
  try {
    await deps.moveThemeLevel(parseThemeId(themeId), parseTaskId(levelId), direction);
    bustCaches(deps);
    return { status: "success" };
  } catch (error) {
    if (error instanceof AdminContentError) {
      return { status: "error", code: mapParamError(error) };
    }
    console.error("moveThemeLevelAction failed", error);
    return { status: "error", code: "generic" };
  }
}

type GenerateDeps = {
  requireUser: typeof requireUser;
  getQuizTaskById: typeof getQuizTaskById;
  insertGeneratedDrafts: typeof insertGeneratedDrafts;
  generateDrafts: typeof generateSimilarDrafts;
  llmReady: () => boolean;
  complete: LlmComplete;
  revalidatePath: typeof revalidatePath;
  invalidateCatalogCache: typeof invalidateCatalogCache;
  consumeBudget?: BudgetFn;
};

type PublishDeps = {
  requireUser: typeof requireUser;
  publishQuizTask: typeof publishQuizTask;
  revalidatePath: typeof revalidatePath;
  invalidateCatalogCache: typeof invalidateCatalogCache;
  consumeBudget?: BudgetFn;
};

function defaultComplete(): LlmComplete {
  return (system, user, options) => {
    const config = readLlmConfig();
    if (!config) throw new Error("llm_unconfigured");
    return completeLlm(config, system, user, options);
  };
}

export async function generateSimilarTasksAction(
  _prev: GenerateSimilarState,
  formData: FormData,
  deps: GenerateDeps = {
    requireUser,
    getQuizTaskById,
    insertGeneratedDrafts,
    generateDrafts: generateSimilarDrafts,
    llmReady: llmConfigured,
    complete: defaultComplete(),
    revalidatePath,
    invalidateCatalogCache,
    consumeBudget: consumeContentAction,
  },
): Promise<GenerateSimilarState> {
  const user = await deps.requireUser();
  if (!canImportContent(user.role)) {
    return { status: "error", code: "forbidden" };
  }
  const limited = await contentGate(deps, user, "generateSimilarTasks");
  if (limited) return limited;
  if (!deps.llmReady()) {
    return { status: "error", code: "llm" };
  }
  try {
    const fields = readFormFields(formData);
    const taskId = parseTaskId(fields.taskId);
    const count = clampSimilarCount(fields.count);
    if (count == null) {
      return { status: "error", code: "invalid_input" };
    }
    const task = await deps.getQuizTaskById(taskId);
    if (!task) return { status: "error", code: "not_found" };
    const result = await deps.generateDrafts({
      source: {
        id: task.id,
        themeId: task.themeId,
        difficulty: task.difficulty,
        taskText: task.taskText,
        answer1: task.answer1,
        answer2: task.answer2,
        answer3: task.answer3,
        answer4: task.answer4,
        rightAnswerN: task.rightAnswerN,
        params: task.params,
      },
      count,
      complete: deps.complete,
    });
    const saved = await deps.insertGeneratedDrafts(
      task.id,
      task.themeId,
      task.params,
      result.drafts,
    );
    if (saved.length > 0) bustCaches(deps);
    return {
      status: "success",
      saved: saved.length,
      discarded: result.discarded,
      reasons: result.reasons,
    };
  } catch (error) {
    if (error instanceof GenerateSimilarApiError) {
      return { status: "error", code: "llm_api" };
    }
    if (error instanceof AdminContentError) {
      if (
        error.code === "invalid_input" ||
        error.code === "not_found" ||
        error.code === "forbidden"
      ) {
        return { status: "error", code: error.code };
      }
      return { status: "error", code: "generic" };
    }
    console.error("generateSimilarTasksAction failed", error);
    return { status: "error", code: "llm" };
  }
}

export async function publishQuizTaskAction(
  _prev: PublishQuizTaskState,
  formData: FormData,
  deps: PublishDeps = {
    requireUser,
    publishQuizTask,
    revalidatePath,
    invalidateCatalogCache,
    consumeBudget: consumeContentAction,
  },
): Promise<PublishQuizTaskState> {
  const user = await deps.requireUser();
  if (!canImportContent(user.role)) {
    return { status: "error", code: "forbidden" };
  }
  const limited = await contentGate(deps, user, "publishQuizTask");
  if (limited) return limited;
  try {
    const taskId = parseTaskId(formData.get("taskId"));
    await deps.publishQuizTask(taskId);
    bustCaches(deps);
    return { status: "success", taskId };
  } catch (error) {
    if (error instanceof AdminContentError) {
      const code = mapDeleteError(error);
      return { status: "error", code: code === "in_use" ? "generic" : code };
    }
    console.error("publishQuizTaskAction failed", error);
    return { status: "error", code: "generic" };
  }
}

type BulkDifficultyDeps = {
  requireUser: typeof requireUser;
  updateQuizTasksDifficulty: typeof updateQuizTasksDifficulty;
  revalidatePath: typeof revalidatePath;
  invalidateCatalogCache: typeof invalidateCatalogCache;
  consumeBudget?: BudgetFn;
};

type PublishManyDeps = {
  requireUser: typeof requireUser;
  publishQuizTasks: typeof publishQuizTasks;
  revalidatePath: typeof revalidatePath;
  invalidateCatalogCache: typeof invalidateCatalogCache;
  consumeBudget?: BudgetFn;
};

function mapBulkWriteError(
  error: AdminContentError,
): "invalid_input" | "not_found" | "forbidden" | "generic" {
  if (
    error.code === "invalid_input" ||
    error.code === "not_found" ||
    error.code === "forbidden"
  ) {
    return error.code;
  }
  return "generic";
}

export async function updateQuizTasksDifficultyAction(
  _prev: BulkDifficultyState,
  formData: FormData,
  deps: BulkDifficultyDeps = {
    requireUser,
    updateQuizTasksDifficulty,
    revalidatePath,
    invalidateCatalogCache,
    consumeBudget: consumeContentAction,
  },
): Promise<BulkDifficultyState> {
  const user = await deps.requireUser();
  if (!canImportContent(user.role)) {
    return { status: "error", code: "forbidden" };
  }
  const limited = await contentGate(deps, user, "updateQuizTasksDifficulty");
  if (limited) return limited;
  try {
    const taskIds = parseTaskIds(formData.getAll("taskId"), ADMIN_TASKS_PAGE_SIZE);
    const difficulty = Number(formData.get("difficulty"));
    const count = await deps.updateQuizTasksDifficulty(taskIds, difficulty);
    bustCaches(deps);
    return { status: "success", count };
  } catch (error) {
    if (error instanceof AdminContentError) {
      return { status: "error", code: mapBulkWriteError(error) };
    }
    console.error("updateQuizTasksDifficultyAction failed", error);
    return { status: "error", code: "generic" };
  }
}

export async function publishQuizTasksAction(
  _prev: PublishQuizTasksState,
  formData: FormData,
  deps: PublishManyDeps = {
    requireUser,
    publishQuizTasks,
    revalidatePath,
    invalidateCatalogCache,
    consumeBudget: consumeContentAction,
  },
): Promise<PublishQuizTasksState> {
  const user = await deps.requireUser();
  if (!canImportContent(user.role)) {
    return { status: "error", code: "forbidden" };
  }
  const limited = await contentGate(deps, user, "publishQuizTasks");
  if (limited) return limited;
  try {
    const taskIds = parseTaskIds(formData.getAll("taskId"), ADMIN_TASKS_PAGE_SIZE);
    const count = await deps.publishQuizTasks(taskIds);
    bustCaches(deps);
    return { status: "success", count };
  } catch (error) {
    if (error instanceof AdminContentError) {
      return { status: "error", code: mapBulkWriteError(error) };
    }
    console.error("publishQuizTasksAction failed", error);
    return { status: "error", code: "generic" };
  }
}
