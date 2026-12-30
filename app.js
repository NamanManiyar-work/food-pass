import { SOCIETY, WINGS } from "./config.js";
import * as L from "./logic.js";
import * as db from "./store.js";
import { tr, getLang, setLang } from "./i18n.js";
import { h, qrSvg } from "./ui.js";

const S = {
  lang: getLang(), user: null, role: undefined, ev: undefined, events: [], staff: [],
  bookings: [], view: "scan", flatId: null, editId: null, filter: "all", query: "",
  qrOpen: false, serveN: null, history: null, checks: null, busy: false, loaded: false,
};
const t = (k, v) => tr(S.lang, k, v);
const $main = document.getElementById("main");
const $nav = document.getElementById("nav");
const $toast = document.getElementById("toast");
let unsubs = [], evUnsubs = [], stopCamera = null;

export function toast(msg, bad) {
  $toast.textContent = msg;
  $toast.className = "show" + (bad ? " bad" : "");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => ($toast.className = ""), bad ? 5000 : 2500);
}
function fail(e) {
  console.error(e);
  const key = e instanceof L.AppError ? e.key
    : e.code === "permission-denied" ? "errDenied"
    : e.code === "unavailable" ? "offline"
    : e.code === "auth/unauthorized-domain" ? "errDomain"
    : e.code === "auth/popup-blocked" || e.code === "auth/web-storage-unsupported" ? "errBrowser"
    : "errGeneric";
  toast(t(key), true);
}
// run one action at a time, so a double tap cannot serve twice
async function act(fn, done = "saved") {
  if (S.busy) return false;
  S.busy = true; document.body.classList.add("busy");
  try { await fn(); if (done) toast(t(done)); return true; }
  catch (e) { fail(e); return false; }
  finally { S.busy = false; document.body.classList.remove("busy"); render(); }
}

const rupee = (n) => "₹" + Number(n).toLocaleString("en-IN");
const me = () => db.myEmail();
const isAdmin = () => S.role === "admin";
const booking = (id) => S.bookings.find((b) => b.id === id);
const passLink = (b) => new URL("pass.html#" + b.token, location.href).href;
const btn = (label, onclick, cls = "") => h("button", { type: "button", class: "btn " + cls, onclick }, label);
const field = (label, input) => h("label", { class: "field" }, h("span", {}, label), input);
const select = (opts, value, onchange) => {
  const s = h("select", { onchange }, opts.map(([v, l]) => h("option", { value: v }, l)));
  s.value = value; return s;
};

export function go(view, extra = {}) {
  stopCamera?.(); stopCamera = null;
  Object.assign(S, { view, qrOpen: false, serveN: null, history: null }, extra);
  render(true);
  window.scrollTo(0, 0);
}

// ---------- screens ----------
function gate(...kids) {
  $nav.hidden = true;
  $main.replaceChildren(h("div", { class: "gate" }, h("img", { src: "icon-192.png", alt: "" }),
    h("h1", {}, SOCIETY[S.lang]), ...kids));
}

function render(fresh = false) {
  document.getElementById("title").textContent = SOCIETY[S.lang];
  document.getElementById("sub").textContent = S.ev ? `${S.ev.name} · ${S.ev.date}` : "";
  document.getElementById("lang").textContent = S.lang === "en" ? "ગુજરાતી" : "English";
  document.documentElement.lang = S.lang;
  if (!db.configured) return gate(h("p", {}, t("setupNeeded")));
  if (S.user === null) return gate(h("p", {}, t("staffOnly")),
    btn(t("signIn"), () => db.login().catch(fail), "primary"));
  if (S.role === null) return gate(h("p", {}, t("notAllowed")), h("p", { class: "mono" }, me()),
    btn(t("signOut"), db.logout));
  if (!S.user || !S.role || S.ev === undefined) return gate(h("p", {}, t("loading")));

  $nav.hidden = false;
  $nav.replaceChildren(...["add", "scan", "flats", "summary", "more"].map((v) =>
    h("button", { type: "button", class: (S.view === v || (S.view === "detail" && v === "flats")) && "on",
      onclick: () => go(v, { editId: null }) }, h("i", { class: "ic ic-" + v }), t(v))));

  if (!S.ev && S.view !== "more") return $main.replaceChildren(h("p", { class: "card" }, t("noEvent")));
  // Do not redraw screens where someone is typing or the camera is on.
  if (!fresh && (S.view === "add" || S.view === "scan") && $main.dataset.view === S.view) return;
  if (!fresh && S.view === "more" && $main.dataset.view === "more" && $main.contains(document.activeElement)
      && /INPUT/.test(document.activeElement.tagName)) return;
  $main.dataset.view = S.view;
  $main.replaceChildren(...[].concat({ add: addView, scan: scanView, flats: flatsView,
    summary: summaryView, detail: detailView, more: moreView }[S.view]()));
}

function addView() {
  const old = S.editId ? booking(S.editId) : null;
  const rate = old ? old.rate : S.ev.rate;
  const f = old
    ? { wing: old.wing, flat: old.flat, name: old.name, phone: old.phone, lang: old.lang, members: old.members, jain: old.jain }
    : { wing: "A", flat: "", name: "", phone: "", lang: S.lang, members: 1, jain: 0 };
  const already = old ? old.amountPaid : 0;
  let pay = old ? "later" : "full", part = 0, mode = "cash";

  const totalEl = h("div", { class: "total" });
  const dupEl = h("div");
  const partBox = field(t("amount"), h("input", { inputmode: "numeric", oninput: (e) => (part = Number(e.target.value)) }));
  const modeBox = field(t("mode"), select([["cash", t("cash")], ["upi", t("upi")]], mode, (e) => (mode = e.target.value)));
  const due = () => f.members * rate;
  const refresh = () => {
    const bal = due() - already;
    totalEl.replaceChildren(`${t("total")}: ${rupee(due())} (${f.members} × ${rupee(rate)})`,
      old ? h("small", {}, ` ${t("paid")} ${rupee(already)} · ${bal >= 0 ? t("collectAmt", { n: bal }) : t("refundDue", { n: -bal })}`) : "");
    partBox.hidden = pay !== "part";
    modeBox.hidden = pay === "later";
    const id = `${f.wing}-${L.cleanFlat(f.flat)}`;
    dupEl.replaceChildren(!old && booking(id)
      ? h("div", { class: "warn" }, t("exists"), " ", btn(t("open"), () => go("detail", { flatId: id }), "small")) : "");
  };
  const stepper = (key, min, max) => {
    const out = h("b", {}, f[key]);
    const move = (d) => {
      f[key] = Math.min(max(), Math.max(min, f[key] + d)); out.textContent = f[key];
      if (key === "members" && f.jain > f.members) { f.jain = f.members; jainOut.textContent = f.jain; }
      refresh();
    };
    const box = h("div", { class: "stepper" }, btn("−", () => move(-1)), out, btn("+", () => move(1)));
    box.out = out; return box;
  };
  const jainStep = stepper("jain", 0, () => f.members);
  const jainOut = jainStep.out;
  const input = (key, attrs) => h("input", { ...attrs, value: f[key], oninput: (e) => { f[key] = e.target.value; refresh(); } });

  const submit = async (e) => {
    e.preventDefault();
    const clean = { ...f, flat: old ? old.flat : L.cleanFlat(f.flat), name: f.name.trim(), phone: L.cleanPhone(f.phone),
      payNow: pay === "full" ? Math.max(0, due() - already) : pay === "part" ? part : 0, mode };
    if (pay === "part" && !(part > 0)) return toast(t("errAmount"), true);
    const id = old ? old.id : `${clean.wing}-${clean.flat}`;
    await act(async () => {
      if (old) await db.change(S.ev, id, "edit", `members ${old.members}→${clean.members}, paid +${clean.payNow}`, (b) => L.editBooking(b, clean, me()));
      else {
        if (!clean.flat) throw new L.AppError("errFlat");
        await db.change(S.ev, id, "create", `${clean.members} members, paid ${clean.payNow}`, () => L.createBooking(clean, S.ev, me()));
      }
      go("detail", { flatId: id, editId: null });
    });
  };

  const form = h("form", { class: "card", onsubmit: submit, novalidate: true },
    old ? h("h2", {}, `${t("edit")} ${old.id}`) : h("div", { class: "row" },
      field(t("wing"), select(Object.keys(WINGS).map((w) => [w, w]), f.wing, (e) => { f.wing = e.target.value; refresh(); })),
      field(t("flat"), input("flat", { inputmode: "numeric", placeholder: "301", autocomplete: "off" }))),
    dupEl,
    field(t("name"), input("name", { autocomplete: "off", maxlength: 60 })),
    field(t("phone"), input("phone", { inputmode: "tel", placeholder: "98XXXXXXXX", autocomplete: "off" })),
    field(t("msgLang"), select([["en", "English"], ["gu", "ગુજરાતી"]], f.lang, (e) => (f.lang = e.target.value))),
    h("div", { class: "field" }, h("span", {}, t("members")), stepper("members", Math.max(1, old?.served || 0), () => 30)),
    h("div", { class: "field" }, h("span", {}, t("jain")), jainStep),
    totalEl,
    field(t("payNow"), select([["full", t("paidFull")], ["part", t("partPaid")], ["later", t("payLater")]], pay,
      (e) => { pay = e.target.value; refresh(); })),
    partBox, modeBox,
    h("button", { type: "submit", class: "btn primary" }, t(old ? "saveChanges" : "save")),
    old && btn(t("back"), () => go("detail", { flatId: old.id, editId: null })));
  refresh();
  return form;
}

const BADGE = { ok: "stOk", unpaid: "stUnpaid", done: "stDone", cancelled: "stCancelled" };

function detailView() {
  const b = booking(S.flatId);
  if (!b) return h("p", { class: "card" }, t("loading"));
  const st = L.status(b), bal = L.balance(b), left = b.members - b.served;
  const n = (S.serveN = Math.min(S.serveN ?? left, left));
  let mode = "cash";
  const run = (type, detail, fn) => act(() => db.change(S.ev, b.id, type, detail, fn));
  const modeSel = () => select([["cash", t("cash")], ["upi", t("upi")]], mode, (e) => (mode = e.target.value));
  const link = passLink(b);
  const wa = () => {
    const money = bal > 0 ? tr(b.lang, "waDue", { n: bal }) : tr(b.lang, "waPaid", { n: b.amountPaid });
    const text = tr(b.lang, "waText", { s: SOCIETY[b.lang], e: S.ev.name, d: S.ev.date, f: b.id, m: b.members, p: money, l: link });
    window.open(`https://wa.me/${b.phone ? "91" + b.phone : ""}?text=${encodeURIComponent(text)}`, "_blank", "noopener");
  };

  const top = h("div", { class: "card status " + st },
    h("div", { class: "badge" }, t(BADGE[st])),
    h("h2", {}, b.id), h("p", {}, b.name, b.jain ? ` · ${t("jainShort")} ${b.jain}, ${t("regular")} ${b.members - b.jain}` : ""),
    h("div", { class: "nums" }, [[b.members, "members"], [b.served, "served"], [left, "left"]].map(([v, k]) =>
      h("div", {}, h("b", {}, v), h("small", {}, t(k))))),
    h("p", { class: "money" }, `${t("paid")} ${rupee(b.amountPaid)} / ${rupee(b.amountDue)}`),
    bal > 0 && !b.cancelled && h("div", { class: "alert" }, t("collectAmt", { n: bal })),
    bal < 0 && h("div", { class: "alert amber" }, t("refundDue", { n: -bal })));

  const pay = bal > 0 && !b.cancelled && h("div", { class: "card" }, field(t("mode"), modeSel()),
    btn(t("markPaid", { n: bal }), () => confirm(t("markPaid", { n: bal }) + "?") &&
      run("payment", `${bal} ${mode}`, (x) => L.collect(x, bal, mode, me())), "primary"));

  const serve = !b.cancelled && h("div", { class: "card" },
    left > 0 && (L.canServe(b, S.ev)
      ? [h("p", {}, t("howMany")),
         h("div", { class: "stepper big" },
           btn("−", () => { S.serveN = Math.max(1, n - 1); render(); }), h("b", {}, n),
           btn("+", () => { S.serveN = Math.min(left, n + 1); render(); })),
         btn(t("serveN", { n }), async () => {
           if (await run("serve", n, (x) => L.serve(x, n, S.ev))) { S.serveN = null; render(); }
         }, "go")]
      : h("p", { class: "warn" }, t("blocked"))),
    b.served > 0 && btn(t("undo", { n: 1 }), () => confirm(t("undo", { n: 1 }) + "?") &&
      run("undo", 1, (x) => L.undoServe(x, 1)), "quiet"));

  const share = !b.cancelled && h("div", { class: "card" },
    btn(t("sendWa"), wa, "wa"),
    h("div", { class: "row" },
      btn(t("showQr"), () => { S.qrOpen = !S.qrOpen; render(); }),
      btn(t("copyLink"), () => navigator.clipboard.writeText(link).then(() => toast(t("copied")), fail))),
    S.qrOpen && qrSvg(link));

  const manage = h("div", { class: "card" },
    !b.cancelled && btn(t("edit"), () => go("add", { editId: b.id })),
    isAdmin() && b.amountPaid > 0 && btn(t("refundBtn"), () => {
      const v = prompt(t("refundAsk"), bal < 0 ? -bal : b.amountPaid);
      if (v === null) return;
      const m = confirm("UPI?  OK = UPI, Cancel = " + t("cash")) ? "upi" : "cash";
      run("refund", `${v} ${m}`, (x) => L.refund(x, Number(v), m, me()));
    }, "quiet"),
    isAdmin() && !b.cancelled && btn(t("newQr"), () => confirm(t("newQrAsk")) && run("reissue", "new QR", L.reissue), "quiet"),
    isAdmin() && !b.cancelled && b.served === 0 && cancelBox(b, run),
    isAdmin() && b.cancelled && btn(t("restoreB"), () => run("restore", "", L.restore)),
    btn(t("showHistory"), () => act(async () => {
      S.history = (await db.getLog(S.ev.id)).filter((x) => x.flatId === b.id);
    }, null), "quiet"),
    S.history && h("ul", { class: "hist" }, S.history.sort((a, c) => ms(c.at) - ms(a.at)).map((x) =>
      h("li", {}, `${when(x.at)} · ${x.type} ${x.detail} · ${x.by}`))));

  return [top, pay, serve, share, manage].filter(Boolean);
}

function cancelBox(b, run) {
  let how = "keep";
  const opts = [["keep", t("keepMoney")], ["cash", t("refundCash")], ["upi", t("refundUpi")]];
  return h("details", {}, h("summary", {}, t("cancelB")),
    b.amountPaid > 0 && select(opts, how, (e) => (how = e.target.value)),
    btn(t("confirm"), () => confirm(t("cancelAsk", { f: b.id })) &&
      run("cancel", how, (x) => L.cancel(x, how === "keep" ? null : how, me())), "danger"));
}

const ms = (at) => (at?.toMillis ? at.toMillis() : Number(at) || 0);
const when = (at) => (ms(at) ? new Date(ms(at)).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "short" }) : "");

function flatsView() {
  const listEl = h("div", { class: "list" });
  const draw = () => {
    const q = S.query.trim().toLowerCase().replace(/[\s-]/g, "");
    const rows = L.sortBookings(S.bookings).filter((b) =>
      (S.filter === "all" || L.status(b) === S.filter) &&
      (!q || (b.wing + b.flat).toLowerCase().includes(q) || b.name.toLowerCase().replace(/\s/g, "").includes(q)));
    listEl.replaceChildren(...(rows.length ? rows.map((b) =>
      h("button", { type: "button", class: "item " + L.status(b), onclick: () => go("detail", { flatId: b.id }) },
        h("b", {}, b.id), h("span", {}, b.name || "—", h("small", {}, `${b.served}/${b.members} ${t("served")}`)),
        h("em", {}, t(BADGE[L.status(b)])))) : [h("p", { class: "card" }, t("none"))]));
  };
  draw();
  return [
    h("input", { type: "search", class: "search", placeholder: t("search"), value: S.query,
      oninput: (e) => { S.query = e.target.value; draw(); } }),
    h("div", { class: "chips" }, ["all", "unpaid", "ok", "done", "cancelled"].map((k) =>
      h("button", { type: "button", class: S.filter === k && "on", onclick: () => { S.filter = k; render(); } },
        t(k === "all" ? "all" : BADGE[k])))),
    listEl,
  ];
}

function scanView() {
  const video = h("video", { playsinline: true, muted: true });
  const msg = h("p", {}, t("scanHint"));
  const start = btn(t("startCam"), async () => {
    start.hidden = true;
    let stream, stopped = false;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
    } catch { start.hidden = false; return toast(t("camError"), true); }
    stopCamera = () => { stopped = true; stream.getTracks().forEach((x) => x.stop()); };
    if (S.view !== "scan") return stopCamera();
    video.srcObject = stream; video.muted = true; await video.play().catch(() => {});
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    let last = "";
    const tick = async () => {
      if (stopped) return;
      if (video.videoWidth) {
        const k = Math.min(1, 640 / video.videoWidth);
        canvas.width = video.videoWidth * k; canvas.height = video.videoHeight * k;
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const found = window.jsQR(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height);
        if (found?.data && found.data !== last) {
          last = found.data;
          const problem = await openScanned(found.data);
          if (!problem) return;
          msg.textContent = t(problem); toast(t(problem), true);
        }
      }
      setTimeout(tick, 150);
    };
    tick();
  }, "primary");
  return h("div", { class: "card scan" }, video, msg, start);
}

// returns an error key, or null after opening the flat
export async function openScanned(text) {
  const token = L.parseToken(text);
  if (!token) return "badQr";
  try {
    const p = await db.getPass(token);
    if (!p) return "badQr";
    if (p.eventId !== S.ev.id) return "otherEvent";
    const b = booking(p.flatId);
    if (!b || b.token !== token) return "oldQr";
    navigator.vibrate?.(80);
    go("detail", { flatId: b.id });
    return null;
  } catch (e) { fail(e); return "errGeneric"; }
}

function summaryView() {
  const s = L.summarize(S.bookings);
  const stat = (v, k) => h("div", {}, h("b", {}, v), h("small", {}, t(k)));
  return [
    h("div", { class: "card nums wrap" },
      stat(`${s.flats}/${L.TOTAL_FLATS}`, "flatsBooked"), stat(s.members, "booked"), stat(s.served, "served"), stat(s.remaining, "left"),
      stat(s.jain, "jainShort"), stat(s.members - s.jain, "regular")),
    h("div", { class: "card nums wrap" },
      stat(rupee(s.due), "dueTotal"), stat(rupee(s.collected), "collected"), stat(rupee(s.pending), "pending"), stat(rupee(s.refundDue), "refunds"),
      stat(rupee(s.cash), "cash"), stat(rupee(s.upi), "upi")),
    h("div", { class: "card" }, h("h3", {}, t("byWing")), h("table", {}, Object.entries(s.wings).map(([w, v]) =>
      h("tr", {}, h("th", {}, `${t("wing")} ${w}`), h("td", {}, `${v.flats}/${WINGS[w]}`), h("td", {}, `${v.served}/${v.members}`))))),
    h("div", { class: "card" }, h("h3", {}, t("byPerson")), h("table", {}, Object.entries(s.byPerson).map(([who, v]) =>
      h("tr", {}, h("th", {}, who.split("@")[0]), h("td", {}, `${t("cash")} ${rupee(v.cash)}`), h("td", {}, `UPI ${rupee(v.upi)}`))))),
    isAdmin() && btn(t("export"), () => act(exportExcel, null), "primary"),
    isAdmin() && btn(t("print"), printList),
  ].filter(Boolean);
}

export function sheets(list, log, ev) {
  const s = L.summarize(list);
  const sorted = L.sortBookings(list);
  return {
    Summary: [["Society", SOCIETY.en], ["Event", ev.name], ["Date", ev.date], ["Flats booked", s.flats], ["Plates booked", s.members],
      ["Jain plates", s.jain], ["Plates served", s.served], ["Not served", s.remaining], ["Booking amount", s.due],
      ["Collected", s.collected], ["Cash", s.cash], ["UPI", s.upi], ["Pending", s.pending], ["Refund due", s.refundDue]],
    Flats: [["Wing", "Flat", "Name", "Phone", "Members", "Jain", "Regular", "Price", "Amount", "Paid", "Pending", "Status", "Came (served)", "Did not come"],
      ...sorted.map((b) => [b.wing, Number(b.flat), b.name, b.phone, b.members, b.jain, b.members - b.jain, b.rate, b.amountDue,
        b.amountPaid, b.cancelled ? 0 : L.balance(b), L.status(b), b.served, b.cancelled ? 0 : b.members - b.served])],
    Payments: [["Flat", "Amount", "Mode", "Taken by", "Time"],
      ...sorted.flatMap((b) => b.payments.map((p) => [b.id, p.amount, p.mode, p.by, when(p.at)]))],
    History: [["Time", "Flat", "Action", "Detail", "By"],
      ...[...log].sort((a, c) => ms(a.at) - ms(c.at)).map((x) => [when(x.at), x.flatId, x.type, x.detail, x.by])],
  };
}
async function exportExcel() {
  const X = window.XLSX, wb = X.utils.book_new();
  for (const [name, rows] of Object.entries(sheets(S.bookings, await db.getLog(S.ev.id), S.ev))) {
    const ws = X.utils.aoa_to_sheet(rows);
    ws["!cols"] = rows[0].map((_, i) => ({ wch: name === "Summary" ? 22 : i === 2 ? 22 : 14 }));
    X.utils.book_append_sheet(wb, ws, name);
  }
  X.writeFile(wb, `Tulsi-Imperia-${S.ev.date}.xlsx`);
}
function printList() {
  const rows = L.sortBookings(S.bookings).filter((b) => !b.cancelled);
  document.getElementById("print").replaceChildren(
    h("img", { src: "icon-192.png", alt: "" }),
    h("h2", {}, `${SOCIETY.en} — ${S.ev.name} (${S.ev.date})`),
    h("table", {}, h("tr", {}, ["Flat", "Name", "Members", "Served so far", "Pending ₹", "Came ✍"].map((x) => h("th", {}, x))),
      rows.map((b) => h("tr", {}, [b.id, b.name, b.members, b.served, Math.max(0, L.balance(b)), ""].map((x) => h("td", {}, x))))));
  window.print();
}

function moreView() {
  const cards = [h("div", { class: "card" }, h("p", {}, me(), ` (${S.role})`), btn(t("signOut"), db.logout))];
  if (!isAdmin()) return cards;

  const eventForm = (ev) => {
    const d = ev ? { ...ev } : { name: "", date: new Date().toLocaleDateString("en-CA"), rate: "", allowUnpaid: false };
    const inp = (k, attrs) => h("input", { ...attrs, value: d[k], oninput: (e) => (d[k] = e.target.value) });
    return h("form", { onsubmit: (e) => {
      e.preventDefault();
      const rate = Number(d.rate);
      if (!String(d.name).trim() || !d.date || d.rate === "" || !Number.isInteger(rate) || rate < 0) return toast(t("errAmount"), true);
      act(() => db.saveEvent(ev?.id, { name: String(d.name).trim(), date: d.date, rate, allowUnpaid: !!d.allowUnpaid }));
    } },
      field(t("eventName"), inp("name", { maxlength: 60 })), field(t("date"), inp("date", { type: "date" })),
      field(t("rate"), inp("rate", { inputmode: "numeric" })),
      h("label", { class: "check" }, h("input", { type: "checkbox", checked: d.allowUnpaid, onchange: (e) => (d.allowUnpaid = e.target.checked) }), t("allowUnpaid")),
      ev && h("small", {}, t("rateNote")),
      h("button", { type: "submit", class: "btn " + (ev ? "" : "primary") }, t(ev ? "updateEvent" : "createEvent")));
  };
  cards.push(h("div", { class: "card" }, h("h3", {}, t("events")),
    S.events.length > 0 && field(t("current"), select(S.events.map((e) => [e.id, `${e.name} · ${e.date}`]), S.ev?.id || "",
      (e) => act(() => db.setCurrent(e.target.value)))),
    S.ev && eventForm(S.ev),
    h("details", { open: !S.ev }, h("summary", {}, t("createEvent")), eventForm(null))));

  let email = "", name = "";
  cards.push(h("div", { class: "card" }, h("h3", {}, t("volunteers")),
    S.staff.map((v) => h("div", { class: "vol" }, h("span", { class: v.active ? "" : "off" }, v.name || v.id, h("small", {}, v.id)),
      btn(t(v.active ? "remove" : "allowAgain"), () => act(() => db.saveStaff(v.id, { name: v.name, active: !v.active })), "small"))),
    h("form", { onsubmit: (e) => {
      e.preventDefault();
      const id = email.trim().toLowerCase();
      if (!/^[^@\s\/]+@[^@\s\/]+\.[^@\s\/]+$/.test(id)) return toast(t("errGeneric"), true);
      document.activeElement.blur();
      act(() => db.saveStaff(id, { name: name.trim(), active: true }));
    } },
      field(t("name"), h("input", { oninput: (e) => (name = e.target.value) })),
      field(t("gmail"), h("input", { type: "email", oninput: (e) => (email = e.target.value) })),
      h("button", { type: "submit", class: "btn" }, t("addVol")))));

  if (S.ev) cards.push(h("div", { class: "card" },
    btn(t("check"), () => act(async () => { S.checks = await db.securityCheck(S.ev, S.bookings); }, null)),
    S.checks && h("ul", { class: "checks" }, S.checks.map((c) =>
      h("li", { class: c.ok ? "pass" : "fail" }, `${t(c.ok ? "checkPass" : "checkFail")}: ${c.label}`)))));
  return cards;
}

// ---------- start ----------
document.getElementById("lang").addEventListener("click", () => {
  S.lang = S.lang === "en" ? "gu" : "en"; setLang(S.lang); stopCamera?.(); stopCamera = null; render(true);
});
const offline = document.getElementById("offline");
const net = () => { offline.hidden = navigator.onLine; offline.textContent = t("offline"); };
addEventListener("online", net); addEventListener("offline", net); net();

const stopAll = () => { [...unsubs, ...evUnsubs].forEach((u) => u()); unsubs = []; evUnsubs = []; };
if (db.configured) db.watchUser(async (user) => {
  stopAll(); stopCamera?.(); stopCamera = null;
  Object.assign(S, { user, role: undefined, ev: undefined, bookings: [], events: [], staff: [], view: "scan", checks: null });
  render(true);
  if (!user) return;
  try { S.role = await db.myRole(); } catch (e) { fail(e); S.role = null; }
  if (!S.role) return render(true);
  let first = true;
  unsubs.push(db.watchCurrent((id) => {
    evUnsubs.forEach((u) => u()); evUnsubs = []; S.bookings = [];
    if (!id) { S.ev = null; if (isAdmin()) S.view = "more"; return render(true); }
    evUnsubs.push(db.watchEvent(id, (ev) => { const changed = S.ev?.id !== ev?.id; S.ev = ev; render(first || changed); first = false; }, fail));
    evUnsubs.push(db.watchBookings(id, (list) => { S.bookings = list; render(); }, fail));
  }, fail));
  if (isAdmin()) {
    unsubs.push(db.watchEvents((l) => { S.events = l; if (S.view === "more") render(); }, fail));
    unsubs.push(db.watchStaff((l) => { S.staff = l; if (S.view === "more") render(); }, fail));
  }
});
render(true);
