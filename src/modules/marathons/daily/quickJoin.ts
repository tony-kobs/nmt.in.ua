import "server-only";

import { randomBytes } from "node:crypto";
import type { SqlConnection } from "@/lib/db/mysql";
import { absoluteSiteUrl } from "@/lib/siteOrigin";
import { ensureAuthTokenSchema, issueAuthToken } from "@/modules/auth/authTokens";
import { magicLoginPath } from "@/modules/auth/magicLogin";
import { hashPassword } from "@/modules/auth/password";
import { CreateUserError, ensureAuthSchema, insertUserOnConnection } from "@/modules/auth/users";
import { ensureChannelPreferencesSchema } from "@/modules/notifications/channelSchema";
import { saveUserChannelPreference } from "@/modules/notifications/channelStore";
import { escapeTelegramHtml } from "@/modules/telegram/telegramHtml";
import type { TelegramReply } from "@/modules/telegram/taskInteraction";
import { ensureTelegramSchema } from "@/modules/telegram/schema";
import { ensureMarathonSchema } from "../schema";
import { marathonJoinNextPath } from "./publicPage";

/** Telegram deep-link `start` payload, including the `mqj_` prefix. */
export const TELEGRAM_START_PAYLOAD_MAX = 64;

const START_PAYLOAD = /^mqj_([1-9][0-9]{0,15})$/;
const CALLBACK_DATA = /^mqj:([1-9][0-9]{0,15})$/;
const TG_ID = /^[1-9][0-9]{0,19}$/;
const BOT_USERNAME = /^[A-Za-z0-9_]{5,32}$/;
const TG_USERNAME = /^[A-Za-z0-9_]{5,32}$/;

export type TelegramJoinPerson = {
  userId: string;
  chatId: string;
  username?: string;
  firstName?: string;
  lastName?: string;
};

export type QuickJoinPress = TelegramJoinPerson & {
  queryId: string;
  marathonId: number;
};

type ConnFactory = () => Promise<SqlConnection>;

export type QuickJoinDeps = {
  getConnection?: ConnFactory;
  issueMagicLink?: (userId: number) => Promise<{ rawToken: string }>;
  notify?: (input: { marathonId: number; userId: number; chatId: string }) => Promise<void>;
  siteUrl?: (path: string) => string;
};

type MarathonRow = {
  id: number;
  slug: string;
  title: string;
  status: string;
  start_date: string | null;
  unlock_hour: string | null;
  days_count: number | null;
};

type LinkedRow = {
  id: number;
  is_banned: number | boolean | string | null;
  terms_accepted_at: Date | string | null;
  email: string | null;
};

function mysqlErrno(error: unknown): number | null {
  if (!error || typeof error !== "object" || !("errno" in error)) return null;
  const errno = Number((error as { errno?: unknown }).errno);
  return Number.isInteger(errno) ? errno : null;
}

function isDuplicate(error: unknown): boolean {
  if (error instanceof CreateUserError) return error.code === "login_taken";
  return mysqlErrno(error) === 1062;
}

function isBannedFlag(value: LinkedRow["is_banned"]): boolean {
  return value === true || value === 1 || value === "1";
}

function hasTerms(value: LinkedRow["terms_accepted_at"]): boolean {
  if (!value) return false;
  const date = value instanceof Date ? value : new Date(value);
  return !Number.isNaN(date.getTime());
}

function hasEmail(value: string | null | undefined): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

async function loadConnection(): Promise<SqlConnection> {
  const { getConnection } = await import("@/lib/db/mysql");
  return getConnection();
}

export function quickJoinStartPayload(marathonId: number): string | null {
  if (!Number.isSafeInteger(marathonId) || marathonId <= 0) return null;
  const payload = `mqj_${marathonId}`;
  if (payload.length > TELEGRAM_START_PAYLOAD_MAX) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(payload)) return null;
  return payload;
}

export function parseQuickJoinStartPayload(payload: string): number | null {
  if (payload.length > TELEGRAM_START_PAYLOAD_MAX) return null;
  const match = START_PAYLOAD.exec(payload);
  if (!match?.[1]) return null;
  const id = Number(match[1]);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export function parseQuickJoinCallbackData(data: string): number | null {
  if (data.length > 64) return null;
  const match = CALLBACK_DATA.exec(data);
  if (!match?.[1]) return null;
  const id = Number(match[1]);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export function telegramQuickJoinUrl(username: string, marathonId: number): string | null {
  const clean = username.replace(/^@/, "").trim();
  if (!BOT_USERNAME.test(clean)) return null;
  const payload = quickJoinStartPayload(marathonId);
  if (!payload) return null;
  return `https://t.me/${clean}?start=${payload}`;
}

export function displayNameFromTelegram(input: {
  firstName?: string | null;
  lastName?: string | null;
  username?: string | null;
}): string {
  const joined = [input.firstName, input.lastName]
    .map((part) => (part ?? "").replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join(" ")
    .trim();
  const handle = (input.username ?? "").replace(/^@/, "").trim();
  const raw = joined || handle || "Учасник";
  const clipped = Array.from(raw).slice(0, 100).join("").trim();
  return clipped.length >= 2 ? clipped : "Учасник";
}

function telegramUsername(value: string | undefined): string | null {
  const name = (value ?? "").replace(/^@/, "").trim();
  return TG_USERNAME.test(name) ? name : null;
}

function shadowLogin(telegramUserId: string, alt: boolean): string {
  return `${alt ? "tgm" : "tg"}${telegramUserId}`;
}

function anchor(href: string, label: string): string {
  return `<a href="${escapeTelegramHtml(href)}">${escapeTelegramHtml(label)}</a>`;
}

function textReply(chatId: string, text: string, extra: Partial<TelegramReply> = {}): TelegramReply {
  return { chatId, text, parseMode: "HTML", disablePreview: true, ...extra };
}

function consentReply(chatId: string, title: string, marathonId: number, siteUrl: (path: string) => string): TelegramReply {
  const safeTitle = escapeTelegramHtml(title);
  return textReply(
    chatId,
    [
      `Щоб долучитися до марафону «${safeTitle}», підтвердьте згоду з правилами користування і політикою конфіденційності.`,
      "",
      anchor(siteUrl("/rules"), "Правила користування"),
      anchor(siteUrl("/privacy"), "Політика конфіденційності"),
    ].join("\n"),
    {
      replyMarkup: {
        inline_keyboard: [[{ text: "Погоджуюсь, почати", callback_data: `mqj:${marathonId}` }]],
      },
    },
  );
}

function successReply(chatId: string, title: string, loginUrl: string | null): TelegramReply {
  const safeTitle = escapeTelegramHtml(title);
  const lines = [
    `Ви в марафоні «${safeTitle}». Дні і нагадування приходитимуть у цей чат.`,
  ];
  if (loginUrl) {
    lines.push(
      "",
      "Посилання для входу на сайт діє 20 хвилин і відкривається один раз:",
      anchor(loginUrl, "Увійти в кабінет"),
    );
  } else {
    lines.push("", "Не вдалося створити посилання на сайт. Надішліть /start ще раз.");
  }
  return textReply(chatId, lines.join("\n"));
}

function closedReply(chatId: string): TelegramReply {
  return textReply(chatId, "Цей марафон зараз не приймає нові записи.");
}

function bannedReply(chatId: string): TelegramReply {
  return textReply(chatId, "Цей акаунт заблоковано. Напишіть у підтримку.");
}

function invalidReply(chatId: string): TelegramReply {
  return textReply(chatId, "Це посилання марафону недійсне.");
}

function failedReply(chatId: string): TelegramReply {
  return textReply(chatId, "Не вдалося записати вас у марафон. Спробуйте ще раз.");
}

function personOk(person: TelegramJoinPerson): boolean {
  return TG_ID.test(person.userId) && TG_ID.test(person.chatId) && person.userId === person.chatId;
}

export function parseQuickJoinCallback(update: unknown): QuickJoinPress | null {
  if (!update || typeof update !== "object") return null;
  const query = (update as {
    callback_query?: {
      id?: unknown;
      data?: unknown;
      from?: { id?: number; username?: string; first_name?: string; last_name?: string };
      message?: { chat?: { id?: number; type?: string } };
    };
  }).callback_query;
  if (!query || typeof query.id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(query.id)) return null;
  const from = query.from;
  const chat = query.message?.chat;
  const fromId = from?.id;
  if (!from || !chat || chat.type !== "private" || typeof fromId !== "number") return null;
  if (!Number.isSafeInteger(fromId) || fromId <= 0 || chat.id !== fromId) return null;
  if (typeof query.data !== "string") return null;
  const marathonId = parseQuickJoinCallbackData(query.data);
  if (!marathonId) return null;
  return {
    queryId: query.id,
    chatId: String(fromId),
    userId: String(fromId),
    marathonId,
    username: typeof from.username === "string" ? from.username : undefined,
    firstName: typeof from.first_name === "string" ? from.first_name : undefined,
    lastName: typeof from.last_name === "string" ? from.last_name : undefined,
  };
}

async function prepare(getConnection: ConnFactory): Promise<void> {
  await ensureAuthSchema({ getConnection });
  await ensureTelegramSchema(getConnection);
  await ensureMarathonSchema(getConnection);
  await ensureChannelPreferencesSchema(getConnection);
  await ensureAuthTokenSchema(getConnection);
}

async function readMarathon(connection: SqlConnection, marathonId: number, lock: boolean): Promise<MarathonRow | null> {
  const rows = await connection.query<MarathonRow>(
    `SELECT id, slug, title, status, start_date, unlock_hour, days_count
     FROM marathons WHERE id = ? AND kind = 'daily' LIMIT 1${lock ? " FOR UPDATE" : ""}`,
    [marathonId],
  );
  return rows[0] ?? null;
}

async function readLink(connection: SqlConnection, telegramUserId: string, lock: boolean): Promise<LinkedRow | null> {
  const rows = await connection.query<LinkedRow>(
    `SELECT u.id, u.is_banned, u.terms_accepted_at, u.email
     FROM user_telegram_accounts t
     INNER JOIN app_users u ON u.id = t.user_id
     WHERE t.telegram_user_id = ?
     LIMIT 1${lock ? " FOR UPDATE" : ""}`,
    [telegramUserId],
  );
  return rows[0] ?? null;
}

function joinable(row: MarathonRow | null): row is MarathonRow {
  return Boolean(row && (row.status === "draft" || row.status === "active"));
}

function nextPathFor(row: MarathonRow): string {
  return marathonJoinNextPath(row.slug, {
    status: row.status,
    startDate: row.start_date ?? "",
    unlockHour: row.unlock_hour ?? "",
    daysCount: Number(row.days_count) || 1,
  });
}

async function defaultNotify(input: { marathonId: number; userId: number; chatId: string }): Promise<void> {
  const { notifyMarathonRegistration } = await import("./registrationDelivery");
  await notifyMarathonRegistration({
    marathonId: input.marathonId,
    userId: input.userId,
    event: "register",
    chatId: input.chatId,
    channel: "telegram",
  });
}

async function enroll(
  person: TelegramJoinPerson,
  marathonId: number,
  deps: QuickJoinDeps,
): Promise<TelegramReply> {
  if (!personOk(person)) return invalidReply(person.chatId || "0");
  const getConnection = deps.getConnection ?? loadConnection;
  const siteUrl = deps.siteUrl ?? absoluteSiteUrl;
  await prepare(getConnection);

  const run = async (): Promise<
    | { kind: "reply"; reply: TelegramReply }
    | { kind: "enrolled"; title: string; userId: number; nextPath: string }
  > => {
    const connection = await getConnection();
    try {
      await connection.beginTransaction();
      const marathon = await readMarathon(connection, marathonId, true);
      if (!marathon) {
        await connection.rollback();
        return { kind: "reply", reply: invalidReply(person.chatId) };
      }
      if (!joinable(marathon)) {
        await connection.rollback();
        return { kind: "reply", reply: closedReply(person.chatId) };
      }
      let linked = await readLink(connection, person.userId, true);
      if (linked && isBannedFlag(linked.is_banned)) {
        await connection.rollback();
        return { kind: "reply", reply: bannedReply(person.chatId) };
      }
      const username = telegramUsername(person.username);
      if (!linked) {
        let login = shadowLogin(person.userId, false);
        const taken = await connection.query<{ id: number }>(
          `SELECT id FROM app_users WHERE login = ? LIMIT 1 FOR UPDATE`,
          [login],
        );
        if (taken[0]) login = shadowLogin(person.userId, true);
        const created = await insertUserOnConnection(connection, {
          login,
          displayName: displayNameFromTelegram(person),
          passwordHash: hashPassword(randomBytes(32).toString("base64url")),
          role: "student",
          email: null,
          cabinetScope: "full",
          termsAccepted: true,
          passwordUnset: true,
        });
        await connection.execute(
          `INSERT INTO user_telegram_accounts
             (user_id, telegram_user_id, telegram_chat_id, telegram_username)
           VALUES (?, ?, ?, ?)`,
          [created.id, person.userId, person.chatId, username],
        );
        linked = { id: created.id, is_banned: 0, terms_accepted_at: new Date(), email: null };
      } else {
        await connection.execute(
          `UPDATE app_users
           SET terms_accepted_at = CURRENT_TIMESTAMP
           WHERE id = ? AND terms_accepted_at IS NULL`,
          [linked.id],
        );
        await connection.execute(
          `UPDATE user_telegram_accounts
           SET telegram_chat_id = ?, telegram_username = COALESCE(?, telegram_username)
           WHERE user_id = ?`,
          [person.chatId, username, linked.id],
        );
      }
      await connection.execute(
        `INSERT IGNORE INTO marathon_participants (marathon_id, user_id, source)
         VALUES (?, ?, 'telegram')`,
        [marathon.id, linked.id],
      );
      await connection.execute(
        `DELETE FROM marathon_declines WHERE marathon_id = ? AND user_id = ?`,
        [marathon.id, linked.id],
      );
      const emailOn = hasEmail(linked.email) ? 1 : 0;
      await connection.execute(
        `UPDATE marathon_participants
         SET telegram_chat_id = ?,
             telegram_selected_at = CURRENT_TIMESTAMP,
             delivery_channel = 'telegram',
             notify_bot = 1,
             notify_paused = 0,
             notify_email = IF(? = 1, notify_email, 0)
         WHERE marathon_id = ? AND user_id = ?`,
        [person.chatId, emailOn, marathon.id, linked.id],
      );
      const seated = await connection.query<{ user_id: number }>(
        `SELECT user_id FROM marathon_participants WHERE marathon_id = ? AND user_id = ? LIMIT 1`,
        [marathon.id, linked.id],
      );
      if (!seated[0]) {
        await connection.rollback();
        return { kind: "reply", reply: failedReply(person.chatId) };
      }
      const prefs = await connection.query<{ email_on: number | boolean | null }>(
        `SELECT email_on FROM user_channel_preferences
         WHERE user_id = ? AND category = 'marathon' LIMIT 1`,
        [linked.id],
      );
      const keepEmail = emailOn === 1
        ? !prefs[0] || !(prefs[0].email_on === 0 || prefs[0].email_on === false)
        : false;
      await saveUserChannelPreference(connection, linked.id, "marathon", {
        email: keepEmail,
        telegram: true,
      });
      await connection.commit();
      return {
        kind: "enrolled",
        title: marathon.title,
        userId: linked.id,
        nextPath: nextPathFor(marathon),
      };
    } catch (error) {
      try {
        await connection.rollback();
      } catch {
        // Nothing open, or the socket is already closed.
      }
      throw error;
    } finally {
      connection.release();
    }
  };

  let enrolled: Awaited<ReturnType<typeof run>>;
  try {
    enrolled = await run();
  } catch (error) {
    if (!isDuplicate(error)) {
      console.error("marathon quick join", error);
      return failedReply(person.chatId);
    }
    try {
      enrolled = await run();
    } catch (again) {
      console.error("marathon quick join", again);
      return failedReply(person.chatId);
    }
  }
  if (enrolled.kind === "reply") return enrolled.reply;

  let loginUrl: string | null = null;
  try {
    const issue = deps.issueMagicLink ?? ((userId: number) => issueAuthToken(userId, "magic_login"));
    const issued = await issue(enrolled.userId);
    loginUrl = siteUrl(magicLoginPath(issued.rawToken, enrolled.nextPath));
  } catch (error) {
    console.error("marathon quick join magic link", error);
  }
  try {
    const notify = deps.notify ?? defaultNotify;
    await notify({ marathonId, userId: enrolled.userId, chatId: person.chatId });
  } catch (error) {
    console.error("marathon quick join notice", error);
  }
  return successReply(person.chatId, enrolled.title, loginUrl);
}

export async function handleQuickJoinStart(
  person: TelegramJoinPerson,
  marathonId: number,
  deps: QuickJoinDeps = {},
): Promise<TelegramReply> {
  if (!personOk(person) || !Number.isSafeInteger(marathonId) || marathonId <= 0) {
    return invalidReply(person.chatId || "0");
  }
  const getConnection = deps.getConnection ?? loadConnection;
  const siteUrl = deps.siteUrl ?? absoluteSiteUrl;
  await prepare(getConnection);
  const connection = await getConnection();
  try {
    const marathon = await readMarathon(connection, marathonId, false);
    if (!marathon) return invalidReply(person.chatId);
    if (!joinable(marathon)) return closedReply(person.chatId);
    const linked = await readLink(connection, person.userId, false);
    if (linked && isBannedFlag(linked.is_banned)) return bannedReply(person.chatId);
    if (!linked || !hasTerms(linked.terms_accepted_at)) {
      return consentReply(person.chatId, marathon.title, marathon.id, siteUrl);
    }
  } catch (error) {
    console.error("marathon quick join", error);
    return failedReply(person.chatId);
  } finally {
    connection.release();
  }
  return enroll(person, marathonId, deps);
}

export async function handleQuickJoinAccept(
  person: TelegramJoinPerson,
  marathonId: number,
  deps: QuickJoinDeps = {},
): Promise<TelegramReply> {
  return enroll(person, marathonId, deps);
}
