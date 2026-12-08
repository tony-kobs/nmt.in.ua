import assert from "node:assert/strict";
import test from "node:test";

import type { SqlConnection } from "@/lib/db/mysql";
import { hashAuthToken } from "@/modules/auth/authTokens";
import {
  displayNameFromTelegram,
  handleQuickJoinAccept,
  handleQuickJoinStart,
  parseQuickJoinCallback,
  parseQuickJoinStartPayload,
  quickJoinStartPayload,
  telegramQuickJoinUrl,
  TELEGRAM_START_PAYLOAD_MAX,
} from "./quickJoin";

type UserRow = {
  id: number;
  login: string;
  email: string | null;
  password_unset: number;
  terms_accepted_at: Date | null;
  is_banned: number;
  display_name: string;
};

type LinkRow = {
  user_id: number;
  telegram_user_id: string;
  telegram_chat_id: string;
  telegram_username: string | null;
};

type ParticipantRow = {
  marathon_id: number;
  user_id: number;
  source: string | null;
  telegram_chat_id: string | null;
  notify_email: number;
  notify_bot: number;
  delivery_channel: string | null;
};

type MarathonRow = {
  id: number;
  slug: string;
  title: string;
  status: string;
  start_date: string | null;
  unlock_hour: string | null;
  days_count: number;
};

function memory(seed?: { marathon?: Partial<MarathonRow>; user?: Partial<UserRow>; link?: boolean }) {
  const marathon: MarathonRow = {
    id: 7,
    slug: "vesna",
    title: "Весна",
    status: "active",
    start_date: "2026-05-01",
    unlock_hour: "09:00",
    days_count: 5,
    ...seed?.marathon,
  };
  const users: UserRow[] = [];
  const links: LinkRow[] = [];
  const participants: ParticipantRow[] = [];
  const prefs: { user_id: number; email_on: number; telegram_on: number }[] = [];
  let nextId = 10;
  if (seed?.user) {
    users.push({
      id: 5,
      login: "tg5",
      email: null,
      password_unset: 1,
      terms_accepted_at: null,
      is_banned: 0,
      display_name: "Старий",
      ...seed.user,
    });
    if (seed.link) {
      links.push({
        user_id: users[0]!.id,
        telegram_user_id: "100",
        telegram_chat_id: "100",
        telegram_username: null,
      });
    }
  }

  const snapshot = () => JSON.stringify({ users, links, participants, prefs, nextId });
  let saved = snapshot();

  const connection: SqlConnection = {
    beginTransaction: async () => {
      saved = snapshot();
    },
    commit: async () => {
      saved = snapshot();
    },
    rollback: async () => {
      const parsed = JSON.parse(saved) as {
        users: UserRow[];
        links: LinkRow[];
        participants: ParticipantRow[];
        prefs: typeof prefs;
        nextId: number;
      };
      users.splice(0, users.length, ...parsed.users.map((row) => ({
        ...row,
        terms_accepted_at: row.terms_accepted_at ? new Date(row.terms_accepted_at) : null,
      })));
      links.splice(0, links.length, ...parsed.links);
      participants.splice(0, participants.length, ...parsed.participants);
      prefs.splice(0, prefs.length, ...parsed.prefs);
      nextId = parsed.nextId;
    },
    release: () => {},
    query: async <T,>(sql: string, params: unknown[] = []) => {
      if (sql.includes("schema_migrations")) {
        return (params as string[]).map((version) => ({ version })) as T[];
      }
      if (sql.includes("FROM marathons")) {
        const id = Number(params[0]);
        return (marathon.id === id ? [marathon] : []) as T[];
      }
      if (sql.includes("user_telegram_accounts") && sql.includes("app_users")) {
        const telegramId = String(params[0]);
        const link = links.find((row) => row.telegram_user_id === telegramId);
        const user = link ? users.find((row) => row.id === link.user_id) : undefined;
        return (user ? [user] : []) as T[];
      }
      if (sql.includes("FROM app_users WHERE login")) {
        const login = String(params[0]);
        return users.filter((row) => row.login === login) as T[];
      }
      if (sql.includes("user_channel_preferences")) {
        const userId = Number(params[0]);
        return prefs.filter((row) => row.user_id === userId) as T[];
      }
      if (sql.includes("FROM marathon_participants")) {
        const [marathonId, userId] = params;
        return participants.filter((row) => row.marathon_id === Number(marathonId) && row.user_id === Number(userId)) as T[];
      }
      return [] as T[];
    },
    execute: async (sql: string, params: unknown[] = []) => {
      if (sql.includes("INSERT INTO app_users")) {
        const id = nextId;
        nextId += 1;
        users.push({
          id,
          login: String(params[0]),
          email: params[4] == null ? null : String(params[4]),
          password_unset: Number(params[8]),
          terms_accepted_at: Number(params[7]) === 1 ? new Date() : null,
          is_banned: 0,
          display_name: String(params[2]),
        });
        return { insertId: id, affectedRows: 1 };
      }
      if (sql.includes("INSERT INTO user_telegram_accounts")) {
        links.push({
          user_id: Number(params[0]),
          telegram_user_id: String(params[1]),
          telegram_chat_id: String(params[2]),
          telegram_username: params[3] == null ? null : String(params[3]),
        });
        return { insertId: links.length, affectedRows: 1 };
      }
      if (sql.includes("UPDATE app_users") && sql.includes("terms_accepted_at")) {
        const user = users.find((row) => row.id === Number(params[0]));
        if (user && !user.terms_accepted_at) user.terms_accepted_at = new Date();
        return { insertId: 0, affectedRows: 1 };
      }
      if (sql.includes("UPDATE user_telegram_accounts")) {
        const link = links.find((row) => row.user_id === Number(params[2]));
        if (link) {
          link.telegram_chat_id = String(params[0]);
          if (params[1] != null) link.telegram_username = String(params[1]);
        }
        return { insertId: 0, affectedRows: link ? 1 : 0 };
      }
      if (sql.includes("INSERT IGNORE INTO marathon_participants")) {
        const marathonId = Number(params[0]);
        const userId = Number(params[1]);
        if (!participants.some((row) => row.marathon_id === marathonId && row.user_id === userId)) {
          participants.push({
            marathon_id: marathonId,
            user_id: userId,
            source: "telegram",
            telegram_chat_id: null,
            notify_email: 1,
            notify_bot: 0,
            delivery_channel: null,
          });
        }
        return { insertId: 0, affectedRows: 1 };
      }
      if (sql.includes("UPDATE marathon_participants")) {
        const row = participants.find((item) => item.marathon_id === Number(params[2]) && item.user_id === Number(params[3]));
        if (row) {
          row.telegram_chat_id = String(params[0]);
          row.notify_bot = 1;
          row.delivery_channel = "telegram";
          if (Number(params[1]) !== 1) row.notify_email = 0;
        }
        return { insertId: 0, affectedRows: row ? 1 : 0 };
      }
      if (sql.includes("user_channel_preferences")) {
        const userId = Number(params[0]);
        const emailOn = Number(params[2]);
        const telegramOn = Number(params[3]);
        const found = prefs.find((row) => row.user_id === userId);
        if (found) {
          found.email_on = emailOn;
          found.telegram_on = telegramOn;
        } else {
          prefs.push({ user_id: userId, email_on: emailOn, telegram_on: telegramOn });
        }
        return { insertId: 0, affectedRows: 1 };
      }
      return { insertId: 0, affectedRows: 0 };
    },
  };

  return {
    users,
    links,
    participants,
    prefs,
    deps: {
      getConnection: async () => connection,
      siteUrl: (path: string) => `https://nmt.test${path}`,
      issueMagicLink: async () => ({ rawToken: "raw-token-value" }),
      notify: async () => {},
    },
  };
}

const person = {
  userId: "100",
  chatId: "100",
  username: "olenka",
  firstName: "Олена",
  lastName: "Коваль",
};

test("quick-join payload stays inside Telegram's 64-character start limit", () => {
  const payload = quickJoinStartPayload(42);
  assert.equal(payload, "mqj_42");
  assert.ok(payload);
  assert.ok(payload.length <= TELEGRAM_START_PAYLOAD_MAX);
  assert.match(payload, /^[A-Za-z0-9_-]+$/);
  assert.equal(parseQuickJoinStartPayload(payload), 42);
  assert.equal(parseQuickJoinStartPayload("mth_abc"), null);
  assert.equal(parseQuickJoinStartPayload("mqj_0"), null);
  assert.equal(parseQuickJoinStartPayload(`mqj_${"1".repeat(40)}`), null);
  assert.equal(telegramQuickJoinUrl("nmt_bot", 42), "https://t.me/nmt_bot?start=mqj_42");
  assert.equal(telegramQuickJoinUrl("@nmt_bot", 42), "https://t.me/nmt_bot?start=mqj_42");
  assert.equal(telegramQuickJoinUrl("no", 42), null);
  assert.equal(telegramQuickJoinUrl("nmt_bot", 0), null);
});

test("display name prefers Telegram first and last name", () => {
  assert.equal(displayNameFromTelegram({ firstName: "Олена", lastName: "Коваль", username: "olenka" }), "Олена Коваль");
  assert.equal(displayNameFromTelegram({ username: "@olenka" }), "olenka");
  assert.equal(displayNameFromTelegram({}), "Учасник");
  assert.equal(displayNameFromTelegram({ firstName: "Я" }), "Учасник");
});

test("start without an account only asks for consent", async () => {
  const db = memory();
  const reply = await handleQuickJoinStart(person, 7, db.deps);
  assert.equal(db.users.length, 0);
  assert.equal(db.participants.length, 0);
  assert.match(reply.text, /Весна/);
  assert.match(reply.text, /https:\/\/nmt\.test\/rules/);
  assert.match(reply.text, /https:\/\/nmt\.test\/privacy/);
  assert.equal(reply.replyMarkup?.inline_keyboard[0]?.[0]?.text, "Погоджуюсь, почати");
  assert.equal(reply.replyMarkup?.inline_keyboard[0]?.[0]?.callback_data, "mqj:7");
});

test("accept creates one shadow student, joins Telegram, and returns a one-time link", async () => {
  const db = memory();
  const reply = await handleQuickJoinAccept(person, 7, db.deps);
  assert.equal(db.users.length, 1);
  assert.equal(db.users[0]?.login, "tg100");
  assert.equal(db.users[0]?.email, null);
  assert.equal(db.users[0]?.password_unset, 1);
  assert.ok(db.users[0]?.terms_accepted_at);
  assert.equal(db.users[0]?.display_name, "Олена Коваль");
  assert.equal(db.links.length, 1);
  assert.equal(db.links[0]?.telegram_user_id, "100");
  assert.equal(db.participants.length, 1);
  assert.equal(db.participants[0]?.delivery_channel, "telegram");
  assert.equal(db.participants[0]?.notify_bot, 1);
  assert.equal(db.participants[0]?.notify_email, 0);
  assert.equal(db.participants[0]?.source, "telegram");
  assert.equal(db.prefs[0]?.telegram_on, 1);
  assert.equal(db.prefs[0]?.email_on, 0);
  assert.match(reply.text, /Ви в марафоні/);
  assert.match(reply.text, /20 хвилин/);
  assert.match(reply.text, /token=raw-token-value/);
  assert.doesNotMatch(reply.text, new RegExp(hashAuthToken("raw-token-value")));

  const again = await handleQuickJoinAccept(person, 7, db.deps);
  assert.equal(db.users.length, 1);
  assert.equal(db.links.length, 1);
  assert.equal(db.participants.length, 1);
  assert.match(again.text, /token=raw-token-value/);
});

test("an existing Telegram account is reused and consent is skipped after terms", async () => {
  const db = memory({
    link: true,
    user: { id: 5, login: "olenka", email: "olenka@example.com", password_unset: 0, terms_accepted_at: null },
  });
  const consent = await handleQuickJoinStart(person, 7, db.deps);
  assert.match(consent.text, /згоду/);
  assert.equal(db.users.length, 1);
  assert.equal(db.users[0]?.terms_accepted_at, null);
  assert.equal(db.participants.length, 0);

  const joined = await handleQuickJoinAccept(person, 7, db.deps);
  assert.match(joined.text, /Ви в марафоні/);
  assert.equal(db.users.length, 1);
  assert.equal(db.users[0]?.id, 5);
  assert.equal(db.users[0]?.email, "olenka@example.com");
  assert.ok(db.users[0]?.terms_accepted_at);
  assert.equal(db.participants.length, 1);
  assert.equal(db.participants[0]?.notify_email, 1);
  assert.equal(db.links.length, 1);

  const repeat = await handleQuickJoinStart(person, 7, db.deps);
  assert.doesNotMatch(repeat.text, /згоду/);
  assert.equal(db.users.length, 1);
});

test("a taken shadow login does not attach Telegram to someone else's row", async () => {
  const db = memory({
    user: { id: 5, login: "tg100", email: "other@example.com", password_unset: 0, terms_accepted_at: new Date() },
    link: false,
  });
  await handleQuickJoinAccept(person, 7, db.deps);
  assert.equal(db.users.length, 2);
  assert.equal(db.users[1]?.login, "tgm100");
  assert.equal(db.links[0]?.user_id, db.users[1]?.id);
  assert.notEqual(db.links[0]?.user_id, 5);
});

test("closed and banned marathons do not create a participant", async () => {
  const closed = memory({ marathon: { status: "finished" } });
  const closedReply = await handleQuickJoinStart(person, 7, closed.deps);
  assert.match(closedReply.text, /не приймає/);
  assert.equal(closed.users.length, 0);

  const banned = memory({
    link: true,
    user: { is_banned: 1, terms_accepted_at: new Date() },
  });
  const bannedReply = await handleQuickJoinAccept(person, 7, banned.deps);
  assert.match(bannedReply.text, /заблоковано/);
  assert.equal(banned.participants.length, 0);
  assert.equal(banned.users.length, 1);
});

test("the consent callback carries the marathon id", () => {
  const press = parseQuickJoinCallback({
    callback_query: {
      id: "q1",
      data: "mqj:7",
      from: { id: 100, first_name: "Олена", username: "olenka" },
      message: { chat: { id: 100, type: "private" } },
    },
  });
  assert.equal(press?.marathonId, 7);
  assert.equal(press?.userId, "100");
  assert.equal(parseQuickJoinCallback({ callback_query: { id: "q1", data: "mh:today", from: { id: 100 }, message: { chat: { id: 100, type: "private" } } } }), null);
});
