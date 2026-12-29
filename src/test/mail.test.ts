/**
 * Offline fixture tests for mail: header list (names, mailing lists, filters, paging),
 * one mail's text as plain text, missing scope and per-character isolation.
 * Fake ESI, no login, no keychain.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { SCOPES } from "../config.js";
import { MAX_BODY_CHARS, MAX_RECIPIENTS, mail, mailText } from "../mail.js";
import { escapeHtml } from "../auth.js";
import { type FakeReply, type FakeRequest, character, fakeContext, namesReply } from "./fake.js";

delete process.env.EVE_WINGMAN_TIMEZONE;

const ALL = [...SCOPES];
const MIA = character(6001, "Mia Mike", ALL);
const NED = character(6002, "Ned Nova", ALL.filter((s) => s !== "esi-mail.read_mail.v1"));
const OTTO = character(6003, "Otto Oscar", ALL); // ESI answers 403 for everything
const PIA = character(6004, "Pia Papa", ALL); // 120 mails, for paging

const SENDER = 9001;
const OTHER = 9002;
const CORP = 98000001;
const LIST = 145000001;
const NAMES: Record<number, string> = {
  [MIA.id]: MIA.name,
  [PIA.id]: PIA.name,
  [SENDER]: "Buyer Bob",
  [OTHER]: "Other Olga",
  [CORP]: "Some Corp",
};

const to = (id: number, type = "character") => ({ recipient_id: id, recipient_type: type });
const MIA_MAILS = [
  { mail_id: 30, from: SENDER, subject: "Weekly PI Supply Request", timestamp: "2026-12-25T07:16:00Z", is_read: true, recipients: [to(MIA.id)] },
  { mail_id: 20, from: OTHER, subject: "Fleet tonight", timestamp: "2026-12-24T18:00:00Z", recipients: [to(LIST, "mailing_list"), to(CORP, "corporation")] },
  { mail_id: 10, from: SENDER, subject: "Hello", timestamp: "2026-12-20T10:00:00Z", is_read: true, recipients: Array.from({ length: MAX_RECIPIENTS + 2 }, () => to(MIA.id)) },
];
/** mail_id 120 (newest) .. 1; every tenth is from Other Olga. */
const PIA_MAILS = Array.from({ length: 120 }, (_, i) => {
  const id = 120 - i;
  return { mail_id: id, from: id % 10 === 0 ? OTHER : SENDER, subject: `Mail ${id}`, timestamp: "2026-12-01T00:00:00Z", is_read: true, recipients: [to(PIA.id)] };
});

function handler(req: FakeRequest): FakeReply | undefined {
  if (req.path === "/universe/names" && req.method === "POST") return namesReply(NAMES, req);
  const m = /^\/characters\/(\d+)\/mail(?:\/(.+))?$/.exec(req.path);
  if (!m) return undefined;
  const id = Number(m[1]);
  if (id === OTTO.id) return { status: 403, body: { error: "token is not valid for scope(s)" } };
  if (m[2] === "lists") return { body: [{ mailing_list_id: LIST, name: "Miners United" }] };
  if (m[2] === "30") {
    return {
      body: {
        from: SENDER,
        subject: "Weekly PI Supply Request",
        timestamp: "2026-12-25T07:16:00Z",
        read: true,
        recipients: [to(MIA.id)],
        body: '<font size="14" color="#bfffffff">Hi,<br><br>Can you supply <b>26,880</b> Water &amp; Oxygen?<br>See <a href="showinfo:1377//9001">me</a> &lt;soon&gt;</font>',
      },
    };
  }
  if (m[2] === "31") return { body: { from: SENDER, subject: "Long", timestamp: "2026-12-25T07:16:00Z", recipients: [], body: "x".repeat(MAX_BODY_CHARS + 5) } };
  if (m[2]) return undefined;
  const all = id === PIA.id ? PIA_MAILS : MIA_MAILS;
  const last = req.query.get("last_mail_id");
  return { body: all.filter((x) => !last || x.mail_id < Number(last)).slice(0, 50) };
}

test("mailText: markup and entities become plain text", () => {
  assert.equal(mailText('<font size="12">a<br>b<br/><BR>c &amp;amp; &#39;d&#x27; &quot;e&quot;&nbsp;f</font>'), "a\nb\n\nc &amp; 'd' \"e\" f");
  assert.equal(mailText(""), "");
});

test("mailText: no tag survives, however the markup is nested", () => {
  for (const body of ["a<scr<b>ipt>alert(1)</scr</b>ipt>b", "<<i>b>bold<</i>/b>", "<<<a>>>x<b", "<scr<script>ipt>y"]) {
    assert.doesNotMatch(mailText(body), /<[^>]*>/, body);
  }
  assert.equal(mailText("<<i>b>bold<</i>/b>"), "b>bold/b>");
});

test("escapeHtml: markup characters become entities", () => {
  assert.equal(escapeHtml(`<img src=x onerror="a('b')">&`), "&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&amp;");
});

test("mail: headers with names, mailing lists, local time, scope and ESI errors per character", async () => {
  const { ctx, unmatched } = fakeContext(handler, [MIA, NED, OTTO]);
  const r = (await mail(ctx)) as any;
  assert.deepEqual(unmatched, []);
  assert.equal(r.timezone, "Europe/Istanbul");
  const [mia, ned, otto] = r.characters;

  assert.equal(mia.count, 3);
  assert.equal(mia.more_available, undefined);
  assert.deepEqual(mia.mails[0], {
    mail_id: 30,
    timestamp: "2026-12-25T07:16:00Z",
    timestamp_local: "2026-12-25T10:16:00+03:00",
    from: "Buyer Bob",
    to: ["Mia Mike"],
    subject: "Weekly PI Supply Request",
    is_read: true,
  });
  assert.deepEqual(mia.mails[1].to, ["Miners United", "Some Corp"]);
  assert.equal(mia.mails[1].is_read, false);
  assert.equal(mia.mails[2].to.length, MAX_RECIPIENTS);
  assert.equal(mia.mails[2].to_more, 2);

  assert.match(ned.error, /missing the esi-mail\.read_mail\.v1 scope/);
  assert.match(otto.error, /403/);
});

test("mail: search matches subject or sender, unread_only keeps unread", async () => {
  const { ctx } = fakeContext(handler, [MIA]);
  const bySender = (await mail(ctx, { search: "buyer" })) as any;
  assert.deepEqual(bySender.characters[0].mails.map((m: any) => m.mail_id), [30, 10]);
  const bySubject = (await mail(ctx, { search: "FLEET" })) as any;
  assert.deepEqual(bySubject.characters[0].mails.map((m: any) => m.mail_id), [20]);
  const unread = (await mail(ctx, { unreadOnly: true })) as any;
  assert.deepEqual(unread.characters[0].mails.map((m: any) => m.mail_id), [20]);
});

test("mail: limit, and a filter pages back through older mail", async () => {
  const { ctx, calls } = fakeContext(handler, [PIA]);
  const top = (await mail(ctx, { limit: 5 })) as any;
  assert.deepEqual(top.characters[0].mails.map((m: any) => m.mail_id), [120, 119, 118, 117, 116]);
  assert.equal(top.characters[0].more_available, true);
  assert.equal((await mail(ctx, { limit: 999 }) as any).limit, 50);

  const olga = (await mail(ctx, { search: "olga", limit: 50 })) as any;
  assert.deepEqual(olga.characters[0].mails.map((m: any) => m.mail_id), [120, 110, 100, 90, 80, 70, 60, 50, 40, 30, 20, 10]);
  assert.equal(olga.characters[0].mails_searched, 120);
  assert.equal(olga.characters[0].more_available, undefined);
  assert.ok(calls.some((c) => c.query.get("last_mail_id") === "71"));
  assert.ok(calls.some((c) => c.query.get("last_mail_id") === "21"));
});

test("mail: one mail's text, truncation, and mail_id needs one character", async () => {
  const { ctx, unmatched } = fakeContext(handler, [MIA, NED]);
  const r = (await mail(ctx, { character: "mia", mailId: 30 })) as any;
  assert.deepEqual(unmatched, []);
  assert.equal(r.character, "Mia Mike");
  assert.equal(r.from, "Buyer Bob");
  assert.deepEqual(r.to, ["Mia Mike"]);
  assert.equal(r.timestamp_local, "2026-12-25T10:16:00+03:00");
  assert.equal(r.is_read, true);
  assert.equal(r.body, "Hi,\n\nCan you supply 26,880 Water & Oxygen?\nSee me <soon>");
  assert.equal(r.body_truncated, undefined);

  const long = (await mail(ctx, { character: "Mia Mike", mailId: 31 })) as any;
  assert.equal(long.body.length, MAX_BODY_CHARS);
  assert.equal(long.body_truncated, true);

  await assert.rejects(mail(ctx, { mailId: 30 }), /mail_id needs `character`/);
  await assert.rejects(mail(ctx, { character: "Ned Nova", mailId: 30 }), /missing the esi-mail\.read_mail\.v1 scope/);
});
