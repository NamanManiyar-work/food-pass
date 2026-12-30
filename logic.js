// Pure rules of the app: no screen or database code here.
import { WINGS } from "./config.js";

export const TOTAL_FLATS = Object.values(WINGS).reduce((a, b) => a + b, 0);

export class AppError extends Error {
  constructor(key) { super(key); this.key = key; }
}
const need = (ok, key) => { if (!ok) throw new AppError(key); };

export function cleanFlat(s) {
  const v = String(s ?? "").trim().replace(/^0+/, "");
  return /^[1-9][0-9]{0,3}$/.test(v) ? v : "";
}
export function cleanPhone(s) {
  let d = String(s ?? "").replace(/\D/g, "");
  if (d.length === 12 && d.startsWith("91")) d = d.slice(2);
  if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
  return d;
}
export const phoneOk = (p) => p === "" || /^[6-9][0-9]{9}$/.test(p);

export function newToken() {
  const a = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(a, (x) => x.toString(16).padStart(2, "0")).join("");
}
export function parseToken(text) {
  const m = String(text ?? "").match(/(?:^|[#=/])([0-9a-f]{32})$/);
  return m ? m[1] : null;
}

export const balance = (b) => b.amountDue - b.amountPaid; // >0 to collect, <0 to refund
export function status(b) {
  if (b.cancelled) return "cancelled";
  if (balance(b) > 0) return "unpaid";
  if (b.served >= b.members) return "done";
  return "ok";
}
export const canServe = (b, ev) =>
  !b.cancelled && b.served < b.members && (balance(b) <= 0 || ev.allowUnpaid === true);

function checkForm(f) {
  need(Object.hasOwn(WINGS, f.wing), "errFlat");
  need(cleanFlat(f.flat) === f.flat, "errFlat");
  need(f.name.length <= 60, "errName");
  need(phoneOk(f.phone), "errPhone");
  need(Number.isInteger(f.members) && f.members >= 1 && f.members <= 30, "errMembers");
  need(Number.isInteger(f.jain) && f.jain >= 0 && f.jain <= f.members, "errJain");
}
const payment = (amount, mode, by) => ({ amount, mode, by, at: Date.now() });

export function createBooking(f, ev, by) {
  checkForm(f);
  const due = f.members * ev.rate;
  const pay = f.payNow ?? 0;
  need(Number.isInteger(pay) && pay >= 0 && pay <= due, "errAmount");
  return {
    wing: f.wing, flat: f.flat, name: f.name, phone: f.phone, lang: f.lang,
    members: f.members, jain: f.jain, rate: ev.rate, amountDue: due,
    amountPaid: pay, payments: pay ? [payment(pay, f.mode, by)] : [],
    served: 0, cancelled: false, token: newToken(),
  };
}
export function editBooking(b, f, by) {
  need(!b.cancelled, "errCancelled");
  checkForm({ ...f, wing: b.wing, flat: b.flat });
  need(f.members >= b.served, "errBelowServed");
  const due = f.members * b.rate;
  const pay = f.payNow ?? 0;
  need(Number.isInteger(pay) && pay >= 0 && pay <= Math.max(0, due - b.amountPaid), "errAmount");
  return {
    ...b, name: f.name, phone: f.phone, lang: f.lang, members: f.members, jain: f.jain,
    amountDue: due, amountPaid: b.amountPaid + pay,
    payments: pay ? [...b.payments, payment(pay, f.mode, by)] : b.payments,
  };
}
export function collect(b, amount, mode, by) {
  need(!b.cancelled, "errCancelled");
  need(Number.isInteger(amount) && amount > 0 && amount <= balance(b), "errAmount");
  return { ...b, amountPaid: b.amountPaid + amount, payments: [...b.payments, payment(amount, mode, by)] };
}
export function refund(b, amount, mode, by) {
  need(Number.isInteger(amount) && amount > 0 && amount <= b.amountPaid, "errAmount");
  return { ...b, amountPaid: b.amountPaid - amount, payments: [...b.payments, payment(-amount, mode, by)] };
}
export function serve(b, n, ev) {
  need(!b.cancelled, "errCancelled");
  need(balance(b) <= 0 || ev.allowUnpaid === true, "errUnpaid");
  need(Number.isInteger(n) && n >= 1 && b.served + n <= b.members, "errTooMany");
  return { ...b, served: b.served + n };
}
export function undoServe(b, n) {
  need(Number.isInteger(n) && n >= 1 && n <= b.served, "errTooMany");
  return { ...b, served: b.served - n };
}
export function cancel(b, refundMode, by) {
  need(!b.cancelled, "errCancelled");
  need(b.served === 0, "errServedCancel");
  const next = refundMode && b.amountPaid > 0 ? refund(b, b.amountPaid, refundMode, by) : b;
  return { ...next, cancelled: true };
}
export function restore(b) {
  need(b.cancelled, "errGeneric");
  return { ...b, cancelled: false };
}
export function reissue(b) {
  return { ...b, token: newToken() };
}

// The small public copy shown on the resident's QR page. No phone number.
export function passFrom(b, eventId, ev) {
  return {
    eventId, flatId: `${b.wing}-${b.flat}`, eventName: ev.name, eventDate: ev.date,
    name: b.name, members: b.members, jain: b.jain, served: b.served,
    amountDue: b.amountDue, amountPaid: b.amountPaid, active: !b.cancelled, lang: b.lang,
  };
}

export const sortBookings = (list) =>
  [...list].sort((a, b) => a.wing.localeCompare(b.wing) || Number(a.flat) - Number(b.flat));

export function summarize(list) {
  const s = {
    flats: 0, members: 0, jain: 0, served: 0, due: 0, collected: 0, pending: 0, refundDue: 0,
    cash: 0, upi: 0, byPerson: {}, wings: {},
  };
  for (const w of Object.keys(WINGS)) s.wings[w] = { flats: 0, members: 0, served: 0 };
  for (const b of list) {
    // money counts even on cancelled bookings (kept or refunded)
    for (const p of b.payments) {
      s[p.mode] += p.amount;
      s.collected += p.amount;
      s.byPerson[p.by] ??= { cash: 0, upi: 0 };
      s.byPerson[p.by][p.mode] += p.amount;
    }
    if (b.cancelled) continue;
    s.flats++; s.members += b.members; s.jain += b.jain; s.served += b.served; s.due += b.amountDue;
    if (balance(b) > 0) s.pending += balance(b); else s.refundDue -= balance(b);
    const w = s.wings[b.wing];
    w.flats++; w.members += b.members; w.served += b.served;
  }
  s.remaining = s.members - s.served;
  return s;
}
