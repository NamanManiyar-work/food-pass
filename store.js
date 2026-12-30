// Everything that talks to Firebase is here.
import { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";
import { getAuth, GoogleAuthProvider, signInWithPopup, onAuthStateChanged, signOut }
  from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
import { getFirestore, doc, collection, getDoc, getDocs, setDoc, onSnapshot, runTransaction, serverTimestamp }
  from "https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js";
import { firebaseConfig } from "./config.js";
import { AppError, passFrom } from "./logic.js";

export const configured = !String(firebaseConfig.apiKey).startsWith("PASTE");
const app = configured ? initializeApp(firebaseConfig) : null;
const auth = configured ? getAuth(app) : null;
const db = configured ? getFirestore(app) : null;

export const myEmail = () => (auth.currentUser?.email || "").toLowerCase();
export const watchUser = (fn) => onAuthStateChanged(auth, fn);
export const login = () => {
  const p = new GoogleAuthProvider();
  p.setCustomParameters({ prompt: "select_account" });
  return signInWithPopup(auth, p);
};
export const logout = () => signOut(auth);

export async function myRole() {
  try { await getDoc(doc(db, "adminCheck", "me")); return "admin"; }
  catch (e) { if (e.code !== "permission-denied") throw e; }
  const s = await getDoc(doc(db, "staff", myEmail()));
  return s.exists() && s.data().active ? "volunteer" : null;
}

const list = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }));
export const watchCurrent = (fn, err) => onSnapshot(doc(db, "settings", "current"), (s) => fn(s.data()?.eventId || null), err);
export const watchEvent = (id, fn, err) => onSnapshot(doc(db, "events", id), (s) => fn(s.exists() ? { id, ...s.data() } : null), err);
export const watchEvents = (fn, err) => onSnapshot(collection(db, "events"), (s) => fn(list(s)), err);
export const watchBookings = (id, fn, err) => onSnapshot(collection(db, "events", id, "bookings"), (s) => fn(list(s)), err);
export const watchStaff = (fn, err) => onSnapshot(collection(db, "staff"), (s) => fn(list(s)), err);
export const getLog = async (eventId) => list(await getDocs(collection(db, "events", eventId, "log")));

export const saveStaff = (email, data) => setDoc(doc(db, "staff", email), data);
export async function saveEvent(id, data) {
  const ref = id ? doc(db, "events", id) : doc(collection(db, "events"));
  await setDoc(ref, data);
  if (!id) await setCurrent(ref.id);
  return ref.id;
}
export const setCurrent = (eventId) => setDoc(doc(db, "settings", "current"), { eventId });

export async function getPass(token) {
  const s = await getDoc(doc(db, "passes", token));
  return s.exists() ? s.data() : null;
}
export const watchPass = (token, fn, err) => onSnapshot(doc(db, "passes", token), (s) => fn(s.exists() ? s.data() : null), err);

const BOOKING_KEYS = ["wing", "flat", "name", "phone", "lang", "members", "jain", "rate", "amountDue", "amountPaid",
  "payments", "served", "cancelled", "token", "createdBy", "createdAt", "updatedBy", "updatedAt", "logId"];

// One safe write: booking + resident pass + history line, all together or nothing.
// A transaction re-reads the newest data, so two volunteers cannot give the same plate twice.
export function change(ev, flatId, type, detail, fn) {
  if (!navigator.onLine) return Promise.reject(new AppError("offline"));
  const ref = doc(db, "events", ev.id, "bookings", flatId);
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    const old = snap.exists() ? snap.data() : null;
    if (type === "create" && old) throw new AppError("errExists");
    if (type !== "create" && !old) throw new AppError("errGeneric");
    const next = fn(old);
    const logRef = doc(collection(db, "events", ev.id, "log"));
    if (!old) { next.createdBy = myEmail(); next.createdAt = serverTimestamp(); }
    next.updatedBy = myEmail(); next.updatedAt = serverTimestamp(); next.logId = logRef.id;
    const clean = Object.fromEntries(BOOKING_KEYS.map((k) => [k, next[k]]));
    tx.set(ref, clean);
    if (old && old.token !== next.token)
      tx.set(doc(db, "passes", old.token), { ...passFrom(old, ev.id, ev), active: false });
    tx.set(doc(db, "passes", next.token), passFrom(next, ev.id, ev));
    tx.set(logRef, { flatId, type, detail: String(detail), by: myEmail(), at: serverTimestamp() });
    return next;
  });
}

// Admin self-test: try forbidden actions; every one of them must be refused.
export async function securityCheck(ev, bookings) {
  const results = [];
  const mustFail = async (label, fn) => {
    try { await fn(); results.push({ label, ok: false }); }
    catch (e) { results.push({ label, ok: e.code === "permission-denied", code: e.code }); }
  };
  // a visitor who is not logged in
  const guest = getFirestore(initializeApp(firebaseConfig, "guest" + Date.now()));
  await mustFail("Stranger cannot list bookings", () => getDocs(collection(guest, "events", ev.id, "bookings")));
  await mustFail("Stranger cannot list QR passes", () => getDocs(collection(guest, "passes")));
  await mustFail("Stranger cannot read volunteers", () => getDocs(collection(guest, "staff")));
  const b = bookings[0];
  if (b) {
    const ref = doc(db, "events", ev.id, "bookings", b.id);
    const base = Object.fromEntries(BOOKING_KEYS.map((k) => [k, b[k]]));
    const attempt = (patch) => () => {
      const logRef = doc(collection(db, "events", ev.id, "log"));
      return runTransaction(db, async (tx) => {
        await tx.get(ref);
        tx.set(ref, { ...base, ...patch, updatedBy: myEmail(), updatedAt: serverTimestamp(), logId: logRef.id });
        tx.set(logRef, { flatId: b.id, type: "test", detail: "security test", by: myEmail(), at: serverTimestamp() });
      });
    };
    await mustFail("Cannot give more plates than members", attempt({ served: b.members + 1 }));
    await mustFail("Cannot change money without a payment record", attempt({ amountPaid: b.amountPaid + 1 }));
    await mustFail("Cannot change the price of a booking", attempt({ rate: b.rate + 1, amountDue: (b.rate + 1) * b.members }));
    await mustFail("Cannot change without a history line", () => setDoc(ref, { ...base, updatedBy: myEmail(), updatedAt: serverTimestamp() }));
  }
  return results;
}
