import assert from "node:assert/strict";
import test from "node:test";

import { registerMarathonAction } from "./actions";
import { CreateUserError } from "@/modules/auth/users";
import type { AuthUser } from "@/modules/auth/types";

class Redirected extends Error {
  constructor(readonly path: string) {
    super(`redirect ${path}`);
  }
}

const student: AuthUser = {
  id: 77,
  login: "pupil",
  displayName: "Олена К",
  role: "student",
  cabinetScope: "full",
  email: "pupil@school.ua",
  emailVerifyRequired: true,
};

function joinFormWithoutConsent(): FormData {
  const form = joinForm();
  form.delete("acceptTerms");
  return form;
}

const quietAttach = async () => ({
  claimed: false,
  taskSessions: 0,
  taskMappings: 0,
  selfScores: 0,
  skippedSessions: 0,
  pendingGuestRows: 0,
});

function joinForm(): FormData {
  const form = new FormData();
  form.set("slug", "math-5");
  form.set("name", "Олена К");
  form.set("email", "pupil@school.ua");
  form.set("password", "correct-horse");
  form.set("passwordConfirm", "correct-horse");
  form.set("acceptTerms", "1");
  return form;
}

test("marathon join sends the verification letter before check-email", async () => {
  const events: string[] = [];
  await assert.rejects(
    () =>
      registerMarathonAction(joinForm(), {
        loadMarathon: async () => {
          events.push("marathon");
          return { id: 5, status: "active" };
        },
        createUser: async (input) => {
          events.push("user");
          assert.equal(input.role, "student");
          assert.equal(input.cabinetScope, "full");
          assert.equal(input.email, "pupil@school.ua");
          assert.equal(input.termsAccepted, true);
          return student;
        },
        attachGuestDiagnostic: async (userId) => {
          events.push(`attach:${userId}`);
          return quietAttach();
        },
        joinParticipant: async (marathonId, userId) => {
          events.push(`join:${marathonId}:${userId}`);
        },
        sendVerificationMail: async (mail) => {
          events.push(`mail:${mail.email}`);
          assert.equal(mail.userId, 77);
          assert.equal(mail.displayName, "Олена К");
          return { ok: true };
        },
        rememberReturn: async (path) => {
          events.push(`return:${path}`);
        },
        redirectTo: (path) => {
          events.push(`redirect:${path}`);
          throw new Redirected(path);
        },
      }),
    (error: unknown) => error instanceof Redirected,
  );

  assert.deepEqual(events, [
    "marathon",
    "user",
    "attach:77",
    "join:5:77",
    "mail:pupil@school.ua",
    "return:/marathon/math-5/map",
    "redirect:/register/check-email?email=pupil%40school.ua&next=%2Fmarathon%2Fmath-5%2Fmap",
  ]);
});

test("marathon join points at resend when the first letter does not leave", async () => {
  await assert.rejects(
    () =>
      registerMarathonAction(joinForm(), {
        loadMarathon: async () => ({ id: 5, status: "active" }),
        createUser: async () => student,
        attachGuestDiagnostic: quietAttach,
        joinParticipant: async () => {},
        sendVerificationMail: async () => ({ ok: false }),
        rememberReturn: async () => {},
        redirectTo: (path) => {
          throw new Redirected(path);
        },
      }),
    (error: unknown) => {
      assert.ok(error instanceof Redirected);
      assert.equal(
        error.path,
        "/register/check-email?email=pupil%40school.ua&next=%2Fmarathon%2Fmath-5%2Fmap&mail=failed",
      );
      return true;
    },
  );
});

test("marathon join does not send a letter when the email is already taken", async () => {
  let mailed = false;
  await assert.rejects(
    () =>
      registerMarathonAction(joinForm(), {
        loadMarathon: async () => ({ id: 5, status: "active" }),
        createUser: async () => {
          throw new CreateUserError("Email already taken.", "email_taken");
        },
        sendVerificationMail: async () => {
          mailed = true;
          return { ok: true };
        },
        redirectTo: (path) => {
          throw new Redirected(path);
        },
      }),
    (error: unknown) => {
      assert.ok(error instanceof Redirected);
      assert.equal(error.path, "/marathon/math-5/join?error=emailTaken");
      return true;
    },
  );
  assert.equal(mailed, false);
});

test("draft registration returns to the public waiting page", async () => {
  let returnPath = "";
  await assert.rejects(
    () =>
      registerMarathonAction(joinForm(), {
        loadMarathon: async () => ({ id: 5, status: "draft" }),
        createUser: async () => student,
        attachGuestDiagnostic: quietAttach,
        joinParticipant: async () => {},
        sendVerificationMail: async () => ({ ok: true }),
        rememberReturn: async (path) => {
          returnPath = path;
        },
        redirectTo: (path) => {
          throw new Redirected(path);
        },
      }),
    (error: unknown) => error instanceof Redirected,
  );
  assert.equal(returnPath, "/marathon/math-5?joined=1");
});

test("active registration before the start returns to the waiting page", async () => {
  let returnPath = "";
  await assert.rejects(
    () =>
      registerMarathonAction(joinForm(), {
        loadMarathon: async () => ({
          id: 5,
          status: "active",
          startDate: "2099-01-02",
          unlockHour: "09:00",
          daysCount: 3,
        }),
        createUser: async () => student,
        attachGuestDiagnostic: quietAttach,
        joinParticipant: async () => {},
        sendVerificationMail: async () => ({ ok: true }),
        rememberReturn: async (path) => {
          returnPath = path;
        },
        redirectTo: (path) => {
          throw new Redirected(path);
        },
      }),
    (error: unknown) => error instanceof Redirected,
  );
  assert.equal(returnPath, "/marathon/math-5?joined=1");
});

test("marathon join does not create an account without the consent checkbox", async () => {
  let created = false;
  await assert.rejects(
    () =>
      registerMarathonAction(joinFormWithoutConsent(), {
        loadMarathon: async () => ({ id: 5, status: "active" }),
        createUser: async () => {
          created = true;
          return student;
        },
        redirectTo: (path) => {
          throw new Redirected(path);
        },
      }),
    (error: unknown) => {
      assert.ok(error instanceof Redirected);
      assert.equal(error.path, "/marathon/math-5/join?error=termsRequired");
      return true;
    },
  );
  assert.equal(created, false);
});
