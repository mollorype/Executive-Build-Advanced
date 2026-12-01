import { useState, useCallback, useEffect, useRef } from "react";
import { type ShiftPayload, type StaffLoginState, AUTH_STORAGE_KEY, authClient, staffAuth, storedStaffUser, supabase, submitShift } from "./lib/supabase";
import TeamChat, { useChatKeyMaintenance, useChatUnread } from "./components/team-chat";
import TelegramCard from "./components/telegram-card";
import { CHAT_STRINGS } from "./lib/team-chat-core";
import { enqueueShift, flushQueue, useOfflineSync, useQueueItemStatus, type LinkedExpensePayload } from "./lib/offlineQueue";
import { confirmDialog } from "./components/confirm-dialog";
import stmLogo from "./assets/stm-logo.jpg";
import "./index.css";

const stmIcon = `${import.meta.env.BASE_URL}favicon.svg`;

// ─── helpers ────────────────────────────────────────────────────────────────
function n(v: string): number {
  const x = parseFloat(v.replace(/,/g, ""));
  return isNaN(x) ? 0 : x;
}

function fmt(v: number): string {
  if (v === 0) return "—";
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(v);
}

function fmtSigned(v: number): string {
  const f = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(Math.abs(v));
  return (v >= 0 ? "+" : "−") + " " + f + " MMK";
}

// ─── types ───────────────────────────────────────────────────────────────────
type Screen = "login" | "checking" | "denied" | "mode-select" | "form" | "confirm" | "success" | "settings" | "chat";

/** `auto` names the box that was calculated rather than typed (see linkFields). */
interface FuelRow { totalAmount: string; price: string; liters: string; auto?: "totalAmount" | "liters" | null; }
interface DieselRow { cash: string; price: string; }
interface ExpenseItem { name: string; amount: string; profileId?: string; createDebtProfile?: boolean; txnType?: "payment" | "debt"; note?: string; }
type PipaProduct = "92" | "95" | "PD" | "D";
interface PipaItem { product: PipaProduct; containers: string; liters?: string; price: string; total: string; auto?: "containers" | "total" | null; }
interface JellyCanItem { product: PipaProduct; pieces: string; liters: string; price: string; total: string; auto?: "pieces" | "total" | null; }
/** How the Pipa + Jelly Can total was paid. `amount`: cash received (partial) or the extra paid ahead (advance). */
type PipaJellyPayMode = "full" | "partial" | "advance";
interface PipaJellyPay { mode: PipaJellyPayMode; amount: string; note: string; }
interface FormData {
  fuel92: FuelRow;          // Fuel 92 — normal pump
  fuel92New: FuelRow;       // Fuel 92 — new pump (closable)
  fuel92NewOpen: boolean;
  fuel95: FuelRow;
  premiumDiesel: FuelRow;
  pipa: PipaItem[];
  jellyCan: JellyCanItem[];
  /** Missing on drafts saved before this existed — treated as paid in full. */
  pipaJellyPay?: PipaJellyPay;
  diesel: DieselRow;
  expenses: ExpenseItem[];
  actualCash: string;
  shiftDate: string;
}

// ─── Language / i18n ──────────────────────────────────────────────────────────
type Lang = "en" | "my";

const STRINGS = {
  signInTitle:          { en: "Sign in to continue",       my: "အကောင့်ဝင်ပါ။" },
  workEmail:            { en: "Work Email",                 my: "အကောင့်အီးမေးထည့်ပါ" },
  password:             { en: "Password",                   my: "စကားဝှက်" },
  confirmPassword:      { en: "Type it again",              my: "စကားဝှက် ထပ်ရိုက်ပါ" },
  createPassword:       { en: "Create your password",       my: "စကားဝှက် အသစ်ဖန်တီးပါ" },
  enterPassword:        { en: "Enter your password",        my: "စကားဝှက် ထည့်ပါ" },
  signIn:               { en: "Sign in →",                  my: "ဝင်မည် →" },
  fuelProducts:         { en: "Fuel Products",             my: "ဆီ အမျိုးအစား" },
  totalAmount:          { en: "Total Amount",              my: "ရောင်းရငွေ" },
  literPrice:           { en: "Liter Price",               my: "လီတာစျေးနှုန်း" },
  literSold:            { en: "Liters Sold",               my: "ရောင်းရလီတာ" },
  autoCalc:             { en: "auto",                      my: "အလိုအလျောက်" },
  normalPump:           { en: "Normal Pump",               my: "ပုံမှန်ပန့်" },
  newPump:              { en: "New Pump",                  my: "ပန့်အသစ်" },
  addNewPump:           { en: "Add New Pump",              my: "ပန့်အသစ် ထည့်ရန်" },
  pipa:                 { en: "P-P",                      my: "P-P" },
  addPipaEntry:         { en: "Add P-P Entry",            my: "P-P ထည့်ရန်" },
  cashAmount:           { en: "Cash Amount",               my: "ငွေပမာဏ" },
  grandTotalLabel:      { en: "Grand Total (All Products)", my: "စုစုပေါင်းငွေပမာဏ" },
  operationalExpenses:  { en: "Other Costs and Income",    my: "အခြားကုန်ကျစရိတ်/ဝင်ငွေ" },
  expenseName:          { en: "Expense Name",              my: "အကြောင်းအရာ" },
  amount:               { en: "Amount",                    my: "ပမာဏ" },
  actualCash:           { en: "Actual Cash Collected",     my: "ငွေသားပမာဏ" },
  difference:           { en: "Difference",                my: "ကွာခြားချက်" },
  reviewSubmit:         { en: "Review & Submit →",         my: "ပေးပို့မည် →" },
  netExpected:          { en: "Net Expected",              my: "ရှိရမည့်ငွေ" },
  grandTotalShort:      { en: "Grand Total",               my: "စုစုပေါင်းငွေပမာဏ" },
  actualCollected:      { en: "Actual Collected",          my: "ငွေသားပမာဏ" },
  syncedLabel:          { en: "Synced",                    my: "ပေးပို့ပြီး" },
  pendingSyncLabel:     { en: "Pending sync",               my: "ပေးပို့ရန် စောင့်ဆိုင်းနေသည်" },
  offlineLabel:         { en: "Offline",                    my: "အင်တာနက် မရှိပါ" },
  // Sign-in
  appTagline:           { en: "Daily Shift Report Portal", my: "နေ့စဉ် ဆိုင်းအစီရင်ခံစာ" },
  loginIntro:           { en: "Enter your work email to start your shift report.", my: "ဆိုင်းအစီရင်ခံစာ စတင်ရန် အလုပ်အီးမေးလ် ထည့်ပါ။" },
  continueBtn:          { en: "Continue →", my: "ဆက်လုပ်မည် →" },
  firstTimeHelp:        { en: "First time signing in — choose a password (at least {n} characters; numbers are fine). You'll use it every time.", my: "ပထမဆုံးအကြိမ် ဝင်ခြင်းဖြစ်၍ စကားဝှက် ရွေးပါ (အနည်းဆုံး {n} လုံး၊ ဂဏန်းလည်း ရသည်)။ နောက်တိုင်း ဒီစကားဝှက်ဖြင့် ဝင်ရပါမည်။" },
  welcomeBack:          { en: "Welcome back.", my: "ပြန်လည် ကြိုဆိုပါသည်။" },
  change:               { en: "Change", my: "ပြောင်းရန်" },
  savePwSignIn:         { en: "Save password & sign in →", my: "စကားဝှက် သိမ်းပြီး ဝင်မည် →" },
  forgotPw:             { en: "Forgot it? Ask your manager to reset your password.", my: "စကားဝှက် မေ့သွားလျှင် မန်နေဂျာကို ပြန်သတ်မှတ်ပေးရန် ပြောပါ။" },
  confidential:         { en: "STM Daily · Confidential", my: "STM Daily · လျှို့ဝှက်" },
  showPw:               { en: "Show password", my: "စကားဝှက် ပြရန်" },
  hidePw:               { en: "Hide password", my: "စကားဝှက် ဖျောက်ရန်" },
  errWrongPw:           { en: "Wrong password. Try again, or ask your manager to reset it.", my: "စကားဝှက် မှားနေသည်။ ထပ်ကြိုးစားပါ (သို့) မန်နေဂျာကို ပြန်သတ်မှတ်ပေးရန် ပြောပါ။" },
  errNoInternet:        { en: "No internet connection. Connect and try again.", my: "အင်တာနက် မရှိပါ။ ချိတ်ဆက်ပြီး ထပ်ကြိုးစားပါ။" },
  errSignIn:            { en: "Couldn't sign in. Try again.", my: "ဝင်၍ မရပါ။ ထပ်ကြိုးစားပါ။" },
  errEmail:             { en: "Please enter a valid email address.", my: "မှန်ကန်သော အီးမေးလ် ထည့်ပါ။" },
  errPwShort:           { en: "Use at least {n} characters.", my: "အနည်းဆုံး {n} လုံး ထည့်ပါ။" },
  errPwMatch:           { en: "The two passwords don't match.", my: "စကားဝှက် နှစ်ခု မတူပါ။" },
  errHasPw:             { en: "This email already has a password. Sign in with it, or ask your manager to reset it.", my: "ဒီအီးမေးလ်တွင် စကားဝှက် ရှိပြီးသားပါ။ ထိုစကားဝှက်ဖြင့် ဝင်ပါ (သို့) မန်နေဂျာကို ပြန်သတ်မှတ်ပေးရန် ပြောပါ။" },
  errNotListed:         { en: "This email isn't on the STM Daily list. Ask your manager.", my: "ဒီအီးမေးလ်သည် STM Daily စာရင်းတွင် မပါပါ။ မန်နေဂျာကို မေးပါ။" },
  errGeneric:           { en: "Something went wrong. Try again.", my: "အမှားတစ်ခု ဖြစ်သွားသည်။ ထပ်ကြိုးစားပါ။" },
  verifying:            { en: "Verifying access…", my: "စစ်ဆေးနေသည်…" },
  accessNotGranted:     { en: "Access Not Granted", my: "ဝင်ခွင့် မရှိပါ" },
  notOnList:            { en: "{email} is not on the approved list.", my: "{email} သည် ခွင့်ပြုစာရင်းတွင် မပါပါ။" },
  contactManager:       { en: "Contact your manager to get access.", my: "ဝင်ခွင့်ရရန် မန်နေဂျာကို ဆက်သွယ်ပါ။" },
  tryDifferent:         { en: "← Try a Different Email", my: "← အခြား အီးမေးလ်ဖြင့် ဝင်ရန်" },
  switchLanguage:       { en: "Switch language (currently English)", my: "ဘာသာစကား ပြောင်းရန် (လက်ရှိ မြန်မာ)" },
  // Menu
  switchUser:           { en: "Switch User", my: "အကောင့် ပြောင်းရန်" },
  appSettings:          { en: "App Settings", my: "ဆက်တင်များ" },
  openSettings:         { en: "Open app settings", my: "ဆက်တင် ဖွင့်ရန်" },
  selectMode:           { en: "Select Mode", my: "လုပ်ဆောင်ချက် ရွေးပါ" },
  whatToDo:             { en: "What would you like to do?", my: "ဘာလုပ်ချင်ပါသလဲ?" },
  shiftSubmission:      { en: "Daily Shift Submission", my: "နေ့စဉ် ဆိုင်းစာရင်း တင်ရန်" },
  shiftSubmissionDesc:  { en: "Record end-of-shift meter readings, fuel sales & expenses", my: "ဆိုင်းပြီးချိန် မီတာ၊ ဆီရောင်းအားနှင့် ကုန်ကျစရိတ်များ မှတ်ရန်" },
  openForm:             { en: "Open form", my: "ဖောင် ဖွင့်ရန်" },
  chatDesc:             { en: "Message the team and the owner, and share photos", my: "အဖွဲ့နှင့် ပိုင်ရှင်ထံ စာနှင့် ဓာတ်ပုံ ပို့ရန်" },
  openChat:             { en: "Open chat", my: "Chat ဖွင့်ရန်" },
  newMessages1:         { en: "{n} new message", my: "စာအသစ် {n} စောင်" },
  newMessagesN:         { en: "{n} new messages", my: "စာအသစ် {n} စောင်" },
  chatNewAria:          { en: "{title}, {n} new", my: "{title}၊ စာအသစ် {n}" },
  // Shift form
  shiftReportOf:        { en: "{name}'s Shift Report", my: "{name} ၏ ဆိုင်းအစီရင်ခံစာ" },
  shiftDateTime:        { en: "Shift date and time", my: "ဆိုင်း ရက်စွဲနှင့် အချိန်" },
  switchMode:           { en: "Switch mode", my: "ရွေးချယ်မှုသို့ ပြန်ရန်" },
  modeShort:            { en: "← Mode", my: "← နောက်သို့" },
  switchModeLong:       { en: "← Switch Mode", my: "← ရွေးချယ်မှုသို့" },
  fuel92:               { en: "Fuel 92", my: "ဓာတ်ဆီ 92" },
  fuel95:               { en: "Fuel 95", my: "ဓာတ်ဆီ 95" },
  premiumDiesel:        { en: "Premium Diesel", my: "ပရီမီယံ ဒီဇယ်" },
  diesel:               { en: "Diesel", my: "ဒီဇယ်" },
  closeThing:           { en: "Close {x}", my: "{x} ပိတ်ရန်" },
  closeNewPumpQ:        { en: "Close the New Pump? Its numbers will be cleared.", my: "ပန့်အသစ်ကို ပိတ်မလား? ထည့်ထားသော ပမာဏများ ဖျက်ပါမည်။" },
  noPipa:               { en: "No P-P entries — tap + to add one", my: "P-P မရှိသေးပါ — + နှိပ်၍ ထည့်ပါ" },
  entryN:               { en: "Entry {n}", my: "အမှတ် {n}" },
  removePipaN:          { en: "Remove P-P entry {n}", my: "P-P {n} ဖယ်ရန်" },
  product:              { en: "Product", my: "ဆီအမျိုးအစား" },
  containers:           { en: "Containers", my: "P-P အရေအတွက်" },
  pricePerPipa:         { en: "Per Price", my: "တစ်ခု စျေး" },
  totalMMK:             { en: "Total: {a} MMK", my: "စုစုပေါင်း: {a} MMK" },
  jellyCan:             { en: "J-C", my: "J-C" },
  jellyManual:          { en: "18 L a can — change if needed", my: "တစ်ပုံး 18 L — လိုရင် ပြောင်းနိုင်" },
  pjTitle:              { en: "P-P & J-C — Total", my: "P-P နှင့် J-C — စုစုပေါင်း" },
  pjSum:                { en: "Total", my: "စုစုပေါင်း" },
  pjPipaCount:          { en: "{c} P-P", my: "{c} လုံး" },
  pjJellyCount:         { en: "{c} cans", my: "{c} ပုံး" },
  pjPayment:            { en: "Payment", my: "ငွေပေးချေမှု" },
  pjFull:               { en: "All paid in cash", my: "ငွေသား အပြည့်" },
  pjPartial:            { en: "Partly paid", my: "တစ်စိတ်တစ်ပိုင်း" },
  pjAdvance:            { en: "Extra paid in advance", my: "အပို ကြိုတင်ငွေ" },
  pjReceived:           { en: "Cash received", my: "ရရှိသော ငွေသား" },
  pjExtra:              { en: "Extra paid in advance", my: "အပို ကြိုတင်ငွေ" },
  pjUnpaid:             { en: "{a} MMK still to be paid", my: "ကျန်ငွေ {a} MMK (နောက်မှ ပေးမည်)" },
  pjOverHint:           { en: "More than the total — choose “Extra paid in advance”.", my: "စုစုပေါင်းထက် များနေသည် — “အပို ကြိုတင်ငွေ” ကို ရွေးပါ။" },
  pjCashIn:             { en: "Cash for P-P & J-C", my: "P-P/J-C ငွေသား ရရှိငွေ" },
  pjNote:               { en: "Note (who / why) — optional", my: "မှတ်ချက် (ဘယ်သူ / ဘာကြောင့်) — မထည့်လည်းရ" },
  pjNotePh:             { en: "e.g. Ko Aung pays the rest tomorrow", my: "ဥပမာ ကိုအောင် ကျန်ငွေ မနက်ဖြန် ပေးမည်" },
  pjUnpaidLine:         { en: "− P-P / J-C not yet paid", my: "− P-P/J-C မရသေးငွေ" },
  pjAdvanceLine:        { en: "+ P-P / J-C paid in advance", my: "+ P-P/J-C ကြိုတင်ငွေ" },
  noJelly:              { en: "No J-C entries — tap + to add one", my: "J-C မရှိသေးပါ — + နှိပ်၍ ထည့်ပါ" },
  removeJellyN:         { en: "Remove J-C entry {n}", my: "J-C {n} ဖယ်ရန်" },
  pieces:               { en: "Pieces", my: "အရေအတွက်" },
  litersPerCan:         { en: "Liters / Can", my: "တစ်ပုံး လီတာ" },
  litersPerPipa:        { en: "Liters / P-P", my: "P-P တစ်ခု လီတာ" },
  pipaDefaultL:         { en: "Default 1 P-P = 215 L", my: "ပုံမှန် 1 P-P = 215 L" },
  litersTotal:          { en: "{l} L total", my: "စုစုပေါင်း {l} L" },
  pricePerCan:          { en: "Per Price", my: "တစ်ခု စျေး" },
  addJelly:             { en: "Add J-C", my: "J-C ထည့်ရန်" },
  pricePerL:            { en: "Price / L", my: "တစ်လီတာ ဈေး" },
  cashSummary:          { en: "Cash Summary", my: "ငွေသား အကျဉ်းချုပ်" },
  expenseDebtProfile:    { en: "Add to Debt Tracker (create a profile if needed)", my: "အကြွေးစာရင်းသို့ ထည့်ရန် (လိုအပ်ပါက အမည်သစ် ဖွင့်မည်)" },
  debtQueueUnavailable: { en: "This device could not save the debt entry for sync. Free up storage and try again.", my: "ဤစက်တွင် အကြွေးစာရင်း သိမ်းမရပါ။ နေရာလွတ်အောင်လုပ်ပြီး ထပ်ကြိုးစားပါ။" },
  expenseSearchPh:      { en: "Search a profile or type a new name…", my: "အမည် ရှာပါ (သို့) အမည်သစ် ရိုက်ပါ…" },
  expenseNote:          { en: "Note (optional)", my: "မှတ်ချက် (မထည့်လည်းရ)" },
  expenseNotePh:        { en: "e.g. fuel, advance, repair", my: "ဥပမာ ဆီဖိုး၊ ကြိုထုတ်ငွေ၊ ပြင်ဆင်ခ" },
  linked:               { en: "LINKED", my: "ချိတ်ပြီး" },
  debtProfiles:         { en: "Debt Profiles", my: "အကြွေးစာရင်းများ" },
  add:                  { en: "Add", my: "ထည့်" },
  linkedToDebt:         { en: "✓ Linked to Debt Tracker", my: "✓ အကြွေးစာရင်းနှင့် ချိတ်ပြီး" },
  addDebtIncrease:      { en: "↑ Add Debt (increase balance)", my: "↑ အကြွေး ထည့် (ကျန်ငွေ တိုး)" },
  paymentReduce:        { en: "↓ Payment (reduce debt)", my: "↓ ငွေပေးချေ (အကြွေး လျော့)" },
  debtTag:              { en: "↑ DEBT", my: "↑ အကြွေး" },
  payTag:               { en: "↓ PAY", my: "↓ ပေးချေ" },
  removeThing:          { en: "Remove {x}", my: "{x} ဖယ်ရန်" },
  income:               { en: "+ Income", my: "+ ဝင်ငွေ" },
  costs:                { en: "− Costs", my: "− ကုန်ကျစရိတ်" },
  // Review
  back:                 { en: "← Back", my: "← နောက်သို့" },
  reviewSubmission:     { en: "Review Submission", my: "စစ်ဆေးပြီး ပေးပို့ရန်" },
  products:             { en: "Products", my: "ထုတ်ကုန်များ" },
  litersAtPrice:        { en: "{l} L · {p} MMK/L", my: "{l} L · တစ်လီတာ {p} MMK" },
  containersLine:       { en: "{c} containers · {l} L · {p} MMK/P-P", my: "P-P {c} လုံး · {l} L · တစ်ခု {p} MMK" },
  jellyLine:            { en: "{c} cans · {lpc} L/can · {l} L total · {p} MMK/can", my: "{c} ပုံး · တစ်ပုံး {lpc} L · စုစုပေါင်း {l} L · တစ်ခု {p} MMK" },
  cashOnly:             { en: "Cash only · {p} MMK/L", my: "ငွေသားသာ · တစ်လီတာ {p} MMK" },
  expenses:             { en: "Expenses", my: "ကုန်ကျစရိတ်များ" },
  paymentIncome:        { en: "+ Payment Income", my: "+ ပေးချေမှု ဝင်ငွေ" },
  otherCosts:           { en: "− Other Costs", my: "− အခြား ကုန်ကျစရိတ်" },
  submitting:           { en: "Submitting…", my: "ပေးပို့နေသည်…" },
  confirmSubmit:        { en: "✓ Confirm & Submit", my: "✓ အတည်ပြု ပေးပို့မည်" },
  // Done
  submitted:            { en: "Shift Report Submitted", my: "ဆိုင်းအစီရင်ခံစာ ပေးပို့ပြီးပါပြီ" },
  savedFor:             { en: "Saved for {name}.", my: "{name} အတွက် သိမ်းပြီးပါပြီ။" },
  savedOnDevice:        { en: "saved on this device", my: "ဤဖုန်းတွင် သိမ်းထားသည်" },
  submitAnother:        { en: "Submit Another Shift", my: "နောက်ဆိုင်း တင်ရန်" },
  // Settings
  defaultPrices:        { en: "Default Prices Per Liter (MMK)", my: "ပုံသေ တစ်လီတာ ဈေး (ကျပ်)" },
  autoFilled:           { en: "Auto-filled in the shift form per product", my: "ဆိုင်းဖောင်တွင် အလိုအလျောက် ဖြည့်ပေးပါမည်" },
  savedBang:            { en: "✓ Saved!", my: "✓ သိမ်းပြီး!" },
  saveChanges:          { en: "Save Changes", my: "သိမ်းမည်" },
  // Sync
  offlineShiftsSaved1:  { en: "{n} shift saved, will sync automatically", my: "ဆိုင်း {n} ခု သိမ်းထားသည်၊ အလိုအလျောက် ပို့ပါမည်" },
  offlineShiftsSavedN:  { en: "{n} shifts saved, will sync automatically", my: "ဆိုင်း {n} ခု သိမ်းထားသည်၊ အလိုအလျောက် ပို့ပါမည်" },
  shifts1:              { en: "{n} shift", my: "ဆိုင်း {n} ခု" },
  shiftsN:              { en: "{n} shifts", my: "ဆိုင်း {n} ခု" },
} as const;

type StrKey = keyof typeof STRINGS;

function t(lang: Lang, key: StrKey, vars?: Record<string, string | number>): string {
  let out: string = STRINGS[key][lang];
  if (vars) for (const [k, v] of Object.entries(vars)) out = out.split(`{${k}}`).join(String(v));
  return out;
}

/** Text with one bold part, e.g. "<b>kyaw@stm</b> is not on the list" in either language. */
function tBold(lang: Lang, key: StrKey, name: string, value: string, boldCls: string) {
  const [before, after = ""] = t(lang, key, { [name]: "\u0000" }).split("\u0000");
  return <>{before}<strong className={boldCls}>{value}</strong>{after}</>;
}

const PRODUCT_KEY: Record<PipaProduct, StrKey> = { "92": "fuel92", "95": "fuel95", PD: "premiumDiesel", D: "diesel" };

const RELATION_MY: Record<string, string> = {
  Friends: "သူငယ်ချင်း", Family: "မိသားစု", Own: "ကိုယ်ပိုင်", Contract: "စာချုပ်",
  Vendor: "ရောင်းသူ", Employee: "ဝန်ထမ်း", "On Paper": "စာရွက်ပေါ်", Other: "အခြား",
};

/** Server/sign-in messages come back in English; show them in the chosen language. */
function localizeError(lang: Lang, msg: string): string {
  if (lang === "en") return msg;
  if (/No internet/i.test(msg)) return t(lang, "errNoInternet");
  if (/already has a password/i.test(msg)) return t(lang, "errHasPw");
  if (/isn't on the STM Daily list/i.test(msg)) return t(lang, "errNotListed");
  if (/at least \d+ characters/i.test(msg)) return t(lang, "errPwShort", { n: MIN_STAFF_PASSWORD });
  if (/valid email/i.test(msg)) return t(lang, "errEmail");
  return t(lang, "errGeneric");
}

const LANG_KEY = "stm_daily_lang";

function LangToggle({ lang, setLang }: { lang: Lang; setLang: (l: Lang) => void }) {
  return (
    <button
      type="button"
      onClick={() => {
        const next: Lang = lang === "en" ? "my" : "en";
        setLang(next);
        localStorage.setItem(LANG_KEY, next);
      }}
      aria-label={t(lang, "switchLanguage")}
      className="flex items-center gap-0.5 bg-slate-200 hover:bg-slate-200 border border-slate-200 rounded-lg p-0.5 transition-colors"
    >
      <span className={`text-[11px] font-bold rounded px-1.5 py-0.5 ${lang === "en" ? "bg-blue-600 text-white" : "text-slate-600"}`}>EN</span>
      <span className={`text-[11px] font-bold rounded px-1.5 py-0.5 ${lang === "my" ? "bg-blue-600 text-white" : "text-slate-600"}`}>မြ</span>
    </button>
  );
}

const EMPTY: FormData = {
  fuel92:         { totalAmount: "", price: "", liters: "" },
  fuel92New:      { totalAmount: "", price: "", liters: "" },
  fuel92NewOpen:  true,
  fuel95:         { totalAmount: "", price: "", liters: "" },
  premiumDiesel:  { totalAmount: "", price: "", liters: "" },
  pipa:           [],
  jellyCan:       [],
  pipaJellyPay:   { mode: "full", amount: "", note: "" },
  diesel:         { cash: "", price: "" },
  expenses:       [],
  actualCash:     "",
  shiftDate:      "",
};

/** Litres for one pump row: entered/auto-filled litres, else derived from total ÷ price. */
function fuelRowLiters(row: FuelRow): number {
  return n(row.liters) > 0 ? n(row.liters) : (n(row.price) > 0 ? n(row.totalAmount) / n(row.price) : 0);
}

type Pump92 = { key: "normal" | "new"; row: FuelRow };

/** The Fuel 92 pumps that count: the normal pump always, the new pump only while its card is open. */
function fuel92Pumps(form: FormData): Pump92[] {
  return form.fuel92NewOpen
    ? [{ key: "normal", row: form.fuel92 }, { key: "new", row: form.fuel92New }]
    : [{ key: "normal", row: form.fuel92 }];
}

/** Whether the "new pump" card is shown — remembered per device, since a station either has it or doesn't. */
const NEW_PUMP_KEY = "stm_daily_92_new_pump_open";
function loadNewPumpOpen(): boolean {
  try { return localStorage.getItem(NEW_PUMP_KEY) !== "0"; } catch { return true; }
}
function saveNewPumpOpen(open: boolean) {
  try { localStorage.setItem(NEW_PUMP_KEY, open ? "1" : "0"); } catch { /* storage unavailable — default next time */ }
}

// ─── Input component ─────────────────────────────────────────────────────────
/** Field label, with a small tag when the box holds a calculated value rather than a typed one. */
function FieldLabel({ label, autoHint }: { label: string; autoHint?: string }) {
  return (
    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
      <label className="text-[11px] font-bold text-slate-600 tracking-wide">{label}</label>
      {autoHint && (
        <span className="text-[10px] font-semibold text-blue-700 bg-blue-500/10 rounded px-1.5 py-px leading-tight">{autoHint}</span>
      )}
    </div>
  );
}

/** Text colour for a number box: calculated values are tinted so they read differently from typed ones. */
const autoText = (isAuto: boolean) => (isAuto ? "text-blue-700" : "text-slate-900");

function GoldInput({
  label, value, onChange, placeholder = "0", readOnly = false, prefix, autoHint
}: {
  label: string; value: string; onChange?: (v: string) => void;
  placeholder?: string; readOnly?: boolean; prefix?: string;
  /** Shown beside the label while the value was filled in automatically. */
  autoHint?: string;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <FieldLabel label={label} autoHint={autoHint} />
      <div className="relative">
        {prefix && (
          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-600 text-sm font-semibold select-none">{prefix}</span>
        )}
        <input
          type="number"
          value={value}
          onChange={e => onChange?.(e.target.value)}
          placeholder={placeholder}
          readOnly={readOnly}
          className={[
            "w-full rounded-xl border px-3 py-3 text-base font-semibold outline-none transition-all tabular-nums",
            prefix ? "pl-8" : "",
            readOnly
              ? "bg-slate-50 border-slate-200 text-slate-600 cursor-default"
              : `bg-slate-50 border-slate-200 ${autoText(!!autoHint)} focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 placeholder:text-slate-500`,
          ].join(" ")}
        />
      </div>
    </div>
  );
}

// ─── Pipa / Jelly Can money ─────────────────────────────────────────────────
/** An entry's ရောင်းရငွေ: what was typed, else quantity × price. */
/**
 * Cash in the till for Pipa + Jelly Can: the whole total (paid in full), only what
 * was received (partly paid), or the total plus what was paid ahead (advance).
 * Sales always count the full total; only the expected cash changes.
 */
function pipaJellyCash(total: number, pay: PipaJellyPay | undefined): number {
  if (total <= 0) return 0;
  if (pay?.mode === "partial") return Math.min(total, Math.max(0, n(pay.amount)));
  if (pay?.mode === "advance") return total + Math.max(0, n(pay.amount));
  return total;
}

function pipaItemTotal(i: PipaItem): number {
  return n(i.total ?? "") > 0 ? n(i.total) : n(i.containers) * n(i.price);
}
function jellyItemTotal(i: JellyCanItem): number {
  return n(i.total ?? "") > 0 ? n(i.total) : n(i.pieces) * n(i.price);
}

const qtyStr = (v: number) => (v > 0 ? parseFloat(v.toFixed(3)).toString() : "");
const moneyStr = (v: number) => (v > 0 ? String(Math.round(v)) : "");
/** Fuel cards keep their existing precision: up to 6 decimals, no trailing zeros. */
const fuelNumStr = (v: number) => (v > 0 ? parseFloat(v.toFixed(6)).toString() : "");

type LinkKeys = { total: string; qty: string };
type LinkFmt = { total: (v: number) => string; qty: (v: number) => string };
const FUEL_LINK: LinkKeys = { total: "totalAmount", qty: "liters" };
const FUEL_FMT: LinkFmt = { total: fuelNumStr, qty: fuelNumStr };
const PIPA_LINK: LinkKeys = { total: "total", qty: "containers" };
const JELLY_LINK: LinkKeys = { total: "total", qty: "pieces" };
/** A new Jelly Can entry starts at 18 L a can; staff can change it per entry. */
const JELLY_DEFAULT_LITERS = "18";
const PIPA_DEFAULT_LITERS = "215";
/** Litres in one P-P sold — what the staff typed, 215 if left empty. */
const pipaLiters = (i: PipaItem) => (n(i.liters ?? "") > 0 ? n(i.liters ?? "") : 215);
const PIECE_FMT: LinkFmt = { total: moneyStr, qty: qtyStr };

/**
 * Two boxes tied together by a price (ရောင်းရငွေ = quantity × price), as on the
 * fuel cards and each Pipa / Jelly Can entry.
 *
 * Auto-calculation only ever fills a box that is empty or was itself filled
 * automatically (`auto` names that box). A value the person typed is never
 * overwritten, so a mistake in either box can always be corrected by hand.
 */
function linkFields<T extends { price: string; auto?: string | null }>(
  item: T, keys: LinkKeys, field: string, val: string, fmt: LinkFmt,
): T {
  const r: Record<string, string | null | undefined> = { ...item, [field]: val };
  const price = n(r.price ?? "");
  const has = (key: string) => (r[key] ?? "").trim() !== "";
  const fill = (key: string) => {
    r[key] = key === keys.total
      ? fmt.total(n(r[keys.qty] ?? "") * price)
      : fmt.qty(n(r[keys.total] ?? "") / price);
    r.auto = key;
  };

  if (field === "price") {
    if (price > 0) {
      if (r.auto === keys.total || r.auto === keys.qty) fill(r.auto);       // keep the calculated box in step
      else if (!has(keys.total) && n(r[keys.qty] ?? "") > 0) fill(keys.total);
      else if (!has(keys.qty) && n(r[keys.total] ?? "") > 0) fill(keys.qty);
    }
  } else if (field === keys.total || field === keys.qty) {
    if (r.auto === field) r.auto = null;                                     // typed by hand — it's theirs now
    const other = field === keys.total ? keys.qty : keys.total;
    if (r.auto === other || !has(other)) {                                   // only an empty or calculated box is filled
      if (n(val) > 0 && price > 0) fill(other);
      else if (r.auto === other) { r[other] = ""; r.auto = null; }           // nothing left to calculate it from
    }
  }
  return r as unknown as T;
}

// ─── Pipa panel — multi-item, each with product dropdown + containers + price ──
const PIPA_COLORS: Record<PipaProduct, string> = {
  "92": "bg-blue-500", "95": "bg-emerald-500", "PD": "bg-purple-500", "D": "bg-orange-500",
};

function PipaPanel({ items, onChange, lang }: {
  items: PipaItem[];
  onChange: (items: PipaItem[]) => void;
  lang: Lang;
}) {
  function add() {
    onChange([...items, { product: "92", containers: "", liters: PIPA_DEFAULT_LITERS, price: "", total: "" }]);
  }
  function remove(i: number) {
    onChange(items.filter((_, idx) => idx !== i));
  }
  function update(i: number, field: keyof PipaItem, val: string) {
    onChange(items.map((item, idx) => idx === i ? linkFields(item, PIPA_LINK, field, val, PIECE_FMT) : item));
  }

  return (
    <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
      <div className="px-4 py-2.5 flex items-center gap-2 bg-slate-100 border-b border-slate-200">
        <span className="text-xs font-bold text-amber-700 tracking-wide">{t(lang, "pipa")}</span>
        <span className="ml-auto text-[10px] text-slate-600">{t(lang, "pipaDefaultL")}</span>
      </div>

      {items.length === 0 && (
        <p className="text-xs text-slate-600 text-center py-5">{t(lang, "noPipa")}</p>
      )}

      {items.map((item, i) => {
        const containers = n(item.containers);
        return (
          <div key={i} className="px-4 pt-4 pb-3 border-b border-slate-200 last:border-0">
            <div className="flex items-center gap-2 mb-3">
              <span className={`text-[10px] font-bold text-white rounded px-1.5 py-0.5 ${PIPA_COLORS[item.product]}`}>
                {item.product}
              </span>
              <span className="text-xs font-semibold text-slate-600">{t(lang, "entryN", { n: i + 1 })}</span>
              <button
                type="button"
                onClick={() => remove(i)}
                aria-label={t(lang, "removePipaN", { n: i + 1 })}
                className="ml-auto text-slate-600 hover:text-red-700 transition-colors p-0.5"
              >
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              {/* Product dropdown */}
              <div className="flex flex-col gap-1.5">
                <label className="text-[11px] font-bold text-slate-600 tracking-wide">{t(lang, "product")}</label>
                <select
                  value={item.product}
                  onChange={e => update(i, "product", e.target.value as PipaProduct)}
                  className="w-full rounded-xl border px-3 py-3 text-sm font-semibold outline-none transition-all bg-slate-50 border-slate-200 text-slate-900 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20"
                >
                  <option value="92">{t(lang, "fuel92")}</option>
                  <option value="95">{t(lang, "fuel95")}</option>
                  <option value="PD">{t(lang, "premiumDiesel")}</option>
                  <option value="D">{t(lang, "diesel")}</option>
                </select>
              </div>
              {/* Containers */}
              <div className="flex flex-col gap-1.5">
                <FieldLabel label={t(lang, "containers")} autoHint={item.auto === "containers" ? t(lang, "autoCalc") : undefined} />
                <input
                  type="number"
                  value={item.containers}
                  onChange={e => update(i, "containers", e.target.value)}
                  placeholder="0"
                  className={`w-full rounded-xl border px-3 py-3 text-base font-semibold outline-none transition-all tabular-nums bg-slate-50 border-slate-200 ${autoText(item.auto === "containers")} focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 placeholder:text-slate-500`}
                />
              </div>
              {/* Litres in each P-P (215 unless the staff change it) */}
              <div className="flex flex-col gap-1.5">
                <label className="text-[11px] font-bold text-slate-600 tracking-wide">{t(lang, "litersPerPipa")}</label>
                <input
                  type="number"
                  value={item.liters ?? PIPA_DEFAULT_LITERS}
                  onChange={e => update(i, "liters", e.target.value)}
                  placeholder="215"
                  data-testid="pipa-liters"
                  className="w-full rounded-xl border px-3 py-3 text-base font-semibold outline-none transition-all tabular-nums bg-slate-50 border-slate-200 text-slate-900 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 placeholder:text-slate-500"
                />
                {containers > 0 && (
                  <p className="text-[10px] text-amber-700 font-semibold">{t(lang, "litersTotal", { l: (containers * pipaLiters(item)).toLocaleString("en-US", { maximumFractionDigits: 2 }) })}</p>
                )}
              </div>
              {/* Price per pipa */}
              <GoldInput
                label={t(lang, "pricePerPipa")}
                value={item.price}
                onChange={v => update(i, "price", v)}
                prefix="K"
              />
            </div>
            {/* ရောင်းရငွေ — type the money directly, or let quantity × price fill it */}
            <div className="mt-3">
              <GoldInput
                label={t(lang, "totalAmount")}
                value={item.total ?? ""}
                onChange={v => update(i, "total", v)}
                prefix="K"
                autoHint={item.auto === "total" ? t(lang, "autoCalc") : undefined}
              />
            </div>
          </div>
        );
      })}

      <div className="px-4 py-3 flex items-center justify-between">
        <button
          type="button"
          onClick={add}
          className="flex items-center gap-1.5 text-xs font-bold text-amber-700 hover:text-amber-700 border border-slate-200 hover:border-amber-500/50 rounded-xl px-3 py-1.5 transition-all"
        >
          <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
          </svg>
          {t(lang, "addPipaEntry")}
        </button>
        {items.length > 0 && (
          <span className="text-xs font-bold text-amber-700">
            {t(lang, "totalMMK", { a: fmt(items.reduce((s, item) => s + pipaItemTotal(item), 0)) })}
          </span>
        )}
      </div>
    </div>
  );
}

// ─── Jelly Can panel — multi-item, each with product + pieces + L/can + price ──
function JellyCanPanel({ items, onChange, lang }: {
  items: JellyCanItem[];
  onChange: (items: JellyCanItem[]) => void;
  lang: Lang;
}) {
  function add() {
    onChange([...items, { product: "92", pieces: "", liters: JELLY_DEFAULT_LITERS, price: "", total: "" }]);
  }
  function remove(i: number) { onChange(items.filter((_, idx) => idx !== i)); }
  function update(i: number, field: keyof JellyCanItem, val: string) {
    onChange(items.map((item, idx) => idx === i ? linkFields(item, JELLY_LINK, field, val, PIECE_FMT) : item));
  }

  const panelTotal = items.reduce((s, item) => s + jellyItemTotal(item), 0);

  return (
    <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
      <div className="px-4 py-2.5 flex items-center gap-2 bg-slate-100 border-b border-slate-200">
        <span className="text-xs font-bold text-teal-700 tracking-wide">{t(lang, "jellyCan")}</span>
        <span className="ml-auto text-[10px] text-slate-600">{t(lang, "jellyManual")}</span>
      </div>

      {items.length === 0 && (
        <p className="text-xs text-slate-600 text-center py-5">{t(lang, "noJelly")}</p>
      )}

      {items.map((item, i) => {
        const pieces = n(item.pieces);
        const litersPerCan = n(item.liters);
        const totalLiters = pieces * litersPerCan;
        return (
          <div key={i} className="px-4 pt-4 pb-3 border-b border-slate-200 last:border-0">
            <div className="flex items-center gap-2 mb-3">
              <span className={`text-[10px] font-bold text-white rounded px-1.5 py-0.5 ${PIPA_COLORS[item.product]}`}>
                {item.product}
              </span>
              <span className="text-xs font-semibold text-slate-600">{t(lang, "entryN", { n: i + 1 })}</span>
              <button type="button" onClick={() => remove(i)}
                aria-label={t(lang, "removeJellyN", { n: i + 1 })}
                className="ml-auto text-slate-600 hover:text-red-700 transition-colors p-0.5">
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
            {/* Row 1: Product + Pieces */}
            <div className="grid grid-cols-2 gap-3 mb-3">
              <div className="flex flex-col gap-1.5">
                <label className="text-[11px] font-bold text-slate-600 tracking-wide">{t(lang, "product")}</label>
                <select value={item.product}
                  onChange={e => update(i, "product", e.target.value as PipaProduct)}
                  className="w-full rounded-xl border px-3 py-3 text-sm font-semibold outline-none bg-slate-50 border-slate-200 text-slate-900 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20">
                  <option value="92">{t(lang, "fuel92")}</option>
                  <option value="95">{t(lang, "fuel95")}</option>
                  <option value="PD">{t(lang, "premiumDiesel")}</option>
                  <option value="D">{t(lang, "diesel")}</option>
                </select>
              </div>
              <div className="flex flex-col gap-1.5">
                <FieldLabel label={t(lang, "pieces")} autoHint={item.auto === "pieces" ? t(lang, "autoCalc") : undefined} />
                <input type="number" value={item.pieces}
                  onChange={e => update(i, "pieces", e.target.value)}
                  placeholder="0"
                  className={`w-full rounded-xl border px-3 py-3 text-base font-semibold outline-none tabular-nums bg-slate-50 border-slate-200 ${autoText(item.auto === "pieces")} focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 placeholder:text-slate-500`}
                />
              </div>
            </div>
            {/* Row 2: Liters per can + Price */}
            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1.5">
                <label className="text-[11px] font-bold text-slate-600 tracking-wide">{t(lang, "litersPerCan")}</label>
                <input type="number" value={item.liters}
                  onChange={e => update(i, "liters", e.target.value)}
                  placeholder="0"
                  className="w-full rounded-xl border px-3 py-3 text-base font-semibold outline-none tabular-nums bg-slate-50 border-slate-200 text-slate-900 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 placeholder:text-slate-500"
                />
                {totalLiters > 0 && (
                  <p className="text-[10px] text-teal-700 font-semibold">{t(lang, "litersTotal", { l: totalLiters.toLocaleString("en-US", { maximumFractionDigits: 2 }) })}</p>
                )}
              </div>
              <div className="flex flex-col gap-1.5">
                <label className="text-[11px] font-bold text-slate-600 tracking-wide">{t(lang, "pricePerCan")}</label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-600 text-sm font-semibold select-none">K</span>
                  <input type="number" value={item.price}
                    onChange={e => update(i, "price", e.target.value)}
                    placeholder="0"
                    className="w-full rounded-xl border pl-8 pr-3 py-3 text-base font-semibold outline-none tabular-nums bg-slate-50 border-slate-200 text-slate-900 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 placeholder:text-slate-500"
                  />
                </div>
              </div>
            </div>
            {/* Row 3: ရောင်းရငွေ — type the money directly, or let pieces × price fill it */}
            <div className="mt-3">
              <GoldInput label={t(lang, "totalAmount")} value={item.total ?? ""} onChange={v => update(i, "total", v)} prefix="K"
                autoHint={item.auto === "total" ? t(lang, "autoCalc") : undefined} />
            </div>
          </div>
        );
      })}

      <div className="px-4 py-3 flex items-center justify-between">
        <button type="button" onClick={add}
          className="flex items-center gap-1.5 text-xs font-bold text-teal-700 hover:text-teal-700 border border-slate-200 hover:border-teal-500/50 rounded-xl px-3 py-1.5 transition-all">
          <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
          </svg>
          {t(lang, "addJelly")}
        </button>
        {items.length > 0 && (
          <span className="text-xs font-bold text-teal-700">{t(lang, "totalMMK", { a: fmt(panelTotal) })}</span>
        )}
      </div>
    </div>
  );
}

// ─── Pipa + Jelly Can: one total, with how it was paid ─────────────────────────
function PipaJellySummary({ pipa, jelly, pay, onPay, lang }: {
  pipa: PipaItem[];
  jelly: JellyCanItem[];
  pay: PipaJellyPay;
  onPay: (p: PipaJellyPay) => void;
  lang: Lang;
}) {
  const rows = [
    ...pipa.map(i => ({ kind: "pipa" as const, product: i.product, count: n(i.containers), total: pipaItemTotal(i) })),
    ...jelly.map(i => ({ kind: "jelly" as const, product: i.product, count: n(i.pieces), total: jellyItemTotal(i) })),
  ].filter(r => r.total > 0);
  const total = rows.reduce((s, r) => s + r.total, 0);
  if (total <= 0) return null;

  const cash = pipaJellyCash(total, pay);
  const typed = n(pay.amount);
  const money = (v: number) => new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(v);
  const modes: { id: PipaJellyPayMode; key: StrKey; on: string }[] = [
    { id: "full", key: "pjFull", on: "bg-emerald-600 border-emerald-500 text-white" },
    { id: "partial", key: "pjPartial", on: "bg-amber-500 border-amber-400 text-black" },
    { id: "advance", key: "pjAdvance", on: "bg-sky-600 border-sky-500 text-white" },
  ];

  return (
    <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden" data-testid="pipa-jelly-summary">
      <div className="px-4 py-2.5 flex items-center justify-between gap-2 bg-slate-100 border-b border-slate-200">
        <span className="text-xs font-bold text-amber-700 tracking-wide">{t(lang, "pjTitle")}</span>
        <span className="text-sm font-bold text-slate-900 tabular-nums">{fmt(total)} MMK</span>
      </div>

      {/* Breakdown */}
      <div className="divide-y divide-slate-200">
        {rows.map((r, i) => (
          <div key={i} className="px-4 py-2.5 flex items-center justify-between gap-3 text-sm">
            <div className="flex items-center gap-2 min-w-0">
              <span className={`text-[10px] font-bold text-white rounded px-1.5 py-0.5 ${PIPA_COLORS[r.product]}`}>{r.product}</span>
              <span className={`font-semibold ${r.kind === "pipa" ? "text-amber-700" : "text-teal-700"}`}>{t(lang, r.kind === "pipa" ? "pipa" : "jellyCan")}</span>
              {r.count > 0 && <span className="text-xs text-slate-600">{t(lang, r.kind === "pipa" ? "pjPipaCount" : "pjJellyCount", { c: r.count })}</span>}
            </div>
            <span className="font-semibold text-slate-800 tabular-nums">{fmt(r.total)}</span>
          </div>
        ))}
        <div className="px-4 py-2.5 flex items-center justify-between text-sm bg-slate-100/60">
          <span className="font-bold text-slate-700">{t(lang, "pjSum")}</span>
          <span className="font-bold text-slate-900 tabular-nums">{fmt(total)} MMK</span>
        </div>
      </div>

      {/* How it was paid */}
      <div className="px-4 py-3 border-t border-slate-200 space-y-3">
        <p className="text-[11px] font-bold text-slate-600 tracking-wide">{t(lang, "pjPayment")}</p>
        <div className="grid grid-cols-3 gap-1.5" role="radiogroup" aria-label={t(lang, "pjPayment")}>
          {modes.map(m => (
            <button key={m.id} type="button" role="radio" aria-checked={pay.mode === m.id}
              onClick={() => onPay({ ...pay, mode: m.id, amount: m.id === pay.mode ? pay.amount : "" })}
              className={`rounded-xl border px-1.5 py-2 text-[11px] font-bold leading-tight transition-colors ${pay.mode === m.id ? m.on : "border-slate-200 text-slate-600 hover:text-slate-900"}`}>
              {t(lang, m.key)}
            </button>
          ))}
        </div>

        {pay.mode === "partial" && (
          <div className="space-y-1.5">
            <GoldInput label={t(lang, "pjReceived")} value={pay.amount} onChange={v => onPay({ ...pay, amount: v })} prefix="K" />
            {typed > total
              ? <p className="text-[11px] text-sky-700">{t(lang, "pjOverHint")}</p>
              : <p className="text-[11px] font-semibold text-amber-700">{t(lang, "pjUnpaid", { a: money(total - cash) })}</p>}
          </div>
        )}
        {pay.mode === "advance" && (
          <GoldInput label={t(lang, "pjExtra")} value={pay.amount} onChange={v => onPay({ ...pay, amount: v })} prefix="K" />
        )}
        {pay.mode !== "full" && (
          <div className="flex flex-col gap-1.5">
            <label htmlFor="pj-note" className="text-[11px] font-bold text-slate-600 tracking-wide">{t(lang, "pjNote")}</label>
            <input id="pj-note" type="text" value={pay.note} maxLength={200} onChange={e => onPay({ ...pay, note: e.target.value })}
              placeholder={t(lang, "pjNotePh")}
              className="w-full rounded-xl border px-3 py-3 text-sm font-medium outline-none bg-slate-50 text-slate-900 placeholder:text-slate-500 border-slate-200 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20" />
          </div>
        )}

        <div className="flex items-center justify-between rounded-xl bg-slate-100 border border-slate-200 px-3 py-2.5">
          <span className="text-xs font-semibold text-slate-600">{t(lang, "pjCashIn")}</span>
          <span data-testid="pj-cash" className={`text-sm font-bold tabular-nums ${cash < total ? "text-amber-700" : cash > total ? "text-sky-700" : "text-emerald-700"}`}>{money(cash)} MMK</span>
        </div>
      </div>
    </div>
  );
}

// ─── Product card — full-width horizontal row ────────────────────
function ProductCard({ label, badge, accentText, accentBorder, totalAmount, price, liters, auto, total, onTotalAmount, onPrice, onLiters, lang }: {
  label: string; badge: string; accentText: string; accentBorder: string;
  totalAmount: string; price: string; liters: string; auto?: FuelRow["auto"]; total: number;
  onTotalAmount: (v: string) => void; onPrice: (v: string) => void; onLiters: (v: string) => void;
  lang: Lang;
}) {
  return (
    <div className={`bg-white rounded-2xl border border-slate-200 overflow-hidden border-l-4 ${accentBorder}`}>
      <div className="px-5 pt-4 pb-3 flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <span className={`text-[11px] font-black px-2 py-0.5 rounded-md bg-slate-100 ${accentText}`}>{badge}</span>
          <span className="text-sm font-bold text-slate-900 tracking-wide">{label}</span>
        </div>
        {total > 0 && (
          <span className={`text-base font-bold tabular-nums ${accentText}`}>
            {fmt(total)} <span className="text-slate-600 text-xs font-normal">MMK</span>
          </span>
        )}
      </div>
      <PumpInputs totalAmount={totalAmount} price={price} liters={liters} auto={auto}
        onTotalAmount={onTotalAmount} onPrice={onPrice} onLiters={onLiters} lang={lang} />
    </div>
  );
}

/** Total / price / litres inputs for one pump. */
function PumpInputs({ totalAmount, price, liters, auto, onTotalAmount, onPrice, onLiters, lang }: {
  totalAmount: string; price: string; liters: string; auto?: FuelRow["auto"];
  onTotalAmount: (v: string) => void; onPrice: (v: string) => void; onLiters: (v: string) => void;
  lang: Lang;
}) {
  const hint = (field: "totalAmount" | "liters") => (auto === field ? t(lang, "autoCalc") : undefined);
  return (
    <>
      <div className="px-5 pb-3 grid grid-cols-2 gap-4">
        <GoldInput label={t(lang, "totalAmount")} value={totalAmount} onChange={onTotalAmount} prefix="K" autoHint={hint("totalAmount")} />
        <GoldInput label={t(lang, "literPrice")} value={price} onChange={onPrice} prefix="K" />
      </div>
      <div className="px-5 pb-5">
        <GoldInput label={t(lang, "literSold")} value={liters} onChange={onLiters} autoHint={hint("liters")} />
      </div>
    </>
  );
}

type FuelField = "totalAmount" | "price" | "liters";

// ─── Fuel 92 card — normal pump + closable new pump ────────────────────────────
function Fuel92Card({ normal, fresh, newOpen, total, onField, onOpenNew, onCloseNew, lang }: {
  normal: FuelRow; fresh: FuelRow; newOpen: boolean; total: number;
  onField: (key: "fuel92" | "fuel92New", field: FuelField, v: string) => void;
  onOpenNew: () => void; onCloseNew: () => void;
  lang: Lang;
}) {
  const pumpHeader = (label: string, amount: number, close?: () => void) => (
    <div className="px-5 pb-2 flex items-center justify-between gap-2">
      <span className="text-[11px] font-bold text-slate-600 tracking-wide">{label}</span>
      <div className="flex items-center gap-2">
        {amount > 0 && <span className="text-xs font-semibold text-blue-700 tabular-nums">{fmt(amount)}</span>}
        {close && (
          <button type="button" onClick={close} aria-label={t(lang, "closeThing", { x: t(lang, "newPump") })}
            className="w-7 h-7 flex items-center justify-center rounded-lg text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors">
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        )}
      </div>
    </div>
  );

  return (
    <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden border-l-4 border-l-blue-500">
      <div className="px-5 pt-4 pb-3 flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <span className="text-[11px] font-black px-2 py-0.5 rounded-md bg-slate-100 text-blue-700">92</span>
          <span className="text-sm font-bold text-slate-900 tracking-wide">{t(lang, "fuel92")}</span>
        </div>
        {total > 0 && (
          <span className="text-base font-bold tabular-nums text-blue-700">
            {fmt(total)} <span className="text-slate-600 text-xs font-normal">MMK</span>
          </span>
        )}
      </div>

      {pumpHeader(t(lang, "normalPump"), n(normal.totalAmount))}
      <PumpInputs totalAmount={normal.totalAmount} price={normal.price} liters={normal.liters} auto={normal.auto}
        onTotalAmount={v => onField("fuel92", "totalAmount", v)} onPrice={v => onField("fuel92", "price", v)}
        onLiters={v => onField("fuel92", "liters", v)} lang={lang} />

      {newOpen ? (
        <div className="border-t border-slate-200 pt-3">
          {pumpHeader(t(lang, "newPump"), n(fresh.totalAmount), onCloseNew)}
          <PumpInputs totalAmount={fresh.totalAmount} price={fresh.price} liters={fresh.liters} auto={fresh.auto}
            onTotalAmount={v => onField("fuel92New", "totalAmount", v)} onPrice={v => onField("fuel92New", "price", v)}
            onLiters={v => onField("fuel92New", "liters", v)} lang={lang} />
        </div>
      ) : (
        <div className="px-5 pb-5">
          <button type="button" onClick={onOpenNew}
            className="w-full py-2.5 rounded-xl border border-dashed border-slate-200 hover:border-blue-500/60 text-sm font-semibold text-slate-600 hover:text-blue-700 transition-colors">
            + {t(lang, "addNewPump")}
          </button>
        </div>
      )}
    </div>
  );
}

// ─── Expenses panel — searchable debt profile dropdown + amount ────────────────
type ProfileHit = { id: string; name: string; relation: string };

function ExpensesPanel({ items, onChange, lang }: {
  items: ExpenseItem[];
  onChange: (items: ExpenseItem[]) => void;
  lang: Lang;
}) {
  const [name, setName] = useState("");
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [profileId, setProfileId] = useState<string | undefined>(undefined);
  const [createDebtProfile, setCreateDebtProfile] = useState(true);
  const [txnType, setTxnType] = useState<"payment" | "debt">("debt");
  const [hits, setHits] = useState<ProfileHit[]>([]);
  const [showDrop, setShowDrop] = useState(false);
  const [searching, setSearching] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const searchVersion = useRef(0);

  useEffect(() => {
    function onMouseDown(e: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setShowDrop(false);
    }
    document.addEventListener("mousedown", onMouseDown);
    return () => document.removeEventListener("mousedown", onMouseDown);
  }, []);

  async function handleNameChange(val: string) {
    setName(val);
    setProfileId(undefined);
    const version = ++searchVersion.current;
    setHits([]);
    setShowDrop(false);
    if (val.trim().length < 2) { setSearching(false); return; }
    setSearching(true);
    // Narrow SECURITY DEFINER RPC — returns only id/name/relation. The
    // debt_profiles table itself is not readable by the anon role.
    const { data } = await supabase.rpc("search_debt_profiles_basic", {
      search_term: val.trim(),
    });
    if (version !== searchVersion.current) return;
    setSearching(false);
    if (data && data.length > 0) {
      setHits(data as ProfileHit[]);
      setShowDrop(true);
    } else {
      setHits([]);
      setShowDrop(false);
    }
  }

  function selectHit(hit: ProfileHit) {
    ++searchVersion.current;
    setSearching(false);
    setName(hit.name);
    setProfileId(hit.id);
    setHits([]);
    setShowDrop(false);
  }

  function addItem() {
    const cleanName = name.trim();
    if (!cleanName || !Number.isFinite(n(amount)) || n(amount) <= 0) return;
    const exactHit = hits.filter(hit => hit.name.trim().toLowerCase() === cleanName.toLowerCase());
    if (!profileId && createDebtProfile && exactHit.length > 1) {
      setShowDrop(true);
      return;
    }
    const cleanNote = note.trim();
    onChange([...items, {
      name: cleanName, amount: amount.trim(), profileId,
      createDebtProfile: !profileId && createDebtProfile,
      txnType: profileId ? txnType : createDebtProfile ? "debt" : undefined,
      ...(cleanNote ? { note: cleanNote } : {}),
    }]);
    ++searchVersion.current;
    setSearching(false);
    setName(""); setAmount(""); setNote(""); setProfileId(undefined); setCreateDebtProfile(true);
    setTxnType("debt"); setHits([]); setShowDrop(false);
  }

  function removeItem(idx: number) { onChange(items.filter((_, i) => i !== idx)); }

  const totalCosts  = items.reduce((s, i) => s + (i.txnType !== "payment" ? n(i.amount) : 0), 0);
  const totalIncome = items.reduce((s, i) => s + (i.txnType === "payment" ? n(i.amount) : 0), 0);

  return (
    <div className="flex flex-col gap-3">
      {/* Phones: the name/profile search gets its own full-width row, with Amount + Add
          below it. sm+: one row, as before ("sm:contents" dissolves the inner wrapper). */}
      <div className="flex flex-col sm:flex-row sm:flex-wrap gap-2">
        {/* Name / search combobox */}
        <div className="flex-1 min-w-0 flex flex-col gap-1.5 relative" ref={wrapRef}>
          <label className="text-[11px] font-bold text-slate-600 tracking-wide">{t(lang, "expenseName")}</label>
          <div className="relative">
            <input
              type="text"
              value={name}
              maxLength={120}
              onChange={e => handleNameChange(e.target.value)}
              onKeyDown={e => e.key === "Enter" && addItem()}
              onFocus={() => { if (hits.length > 0) setShowDrop(true); }}
              placeholder={t(lang, "expenseSearchPh")}
              className={`w-full rounded-xl border px-3 ${profileId ? "pr-16" : ""} py-3 text-sm font-medium outline-none bg-slate-50 text-slate-900 placeholder:text-slate-500 transition-colors ${
                profileId
                  ? "border-blue-500 focus:border-blue-400 focus:ring-2 focus:ring-blue-500/20"
                  : "border-slate-200 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20"
              }`}
            />
            {profileId && (
              <span className="absolute right-2 top-1/2 -translate-y-1/2 text-[9px] font-bold bg-blue-500/20 text-blue-700 rounded px-1.5 py-0.5 pointer-events-none">
                {t(lang, "linked")}
              </span>
            )}
            {searching && !profileId && (
              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-600 text-xs animate-pulse">…</span>
            )}
          </div>
          {showDrop && hits.length > 0 && (
            <div className="absolute top-full left-0 right-0 z-50 mt-1 bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden">
              <p className="px-3 py-1.5 text-[10px] font-bold text-slate-600 tracking-wide bg-slate-100 border-b border-slate-200">
                {t(lang, "debtProfiles")}
              </p>
              {hits.map(h => (
                <button
                  key={h.id}
                  type="button"
                  onClick={() => selectHit(h)}
                  className="w-full flex items-center justify-between px-3 py-2.5 text-sm hover:bg-slate-100 transition-colors text-left border-t border-slate-200"
                >
                  <span className="font-semibold text-slate-900">{h.name}</span>
                  <span className="text-xs text-slate-600 ml-2 shrink-0">{lang === "my" ? RELATION_MY[h.relation] ?? h.relation : h.relation}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Optional note — saved with the entry (and on the linked profile) instead of only the name.
            Phones: right under the name; sm+: its own full-width row under name / amount / add. */}
        <div className="flex flex-col gap-1.5 sm:order-last sm:basis-full">
          <label htmlFor="expense-note" className="text-[11px] font-bold text-slate-600 tracking-wide">{t(lang, "expenseNote")}</label>
          <input
            id="expense-note"
            type="text"
            value={note}
            maxLength={200}
            onChange={e => setNote(e.target.value)}
            onKeyDown={e => e.key === "Enter" && addItem()}
            placeholder={t(lang, "expenseNotePh")}
            className="w-full rounded-xl border px-3 py-3 text-sm font-medium outline-none bg-slate-50 text-slate-900 placeholder:text-slate-500 border-slate-200 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20"
          />
        </div>

        <div className="flex gap-2 sm:contents">
        {/* Amount */}
        <div className="flex-1 sm:flex-none sm:w-32 flex flex-col gap-1.5">
          <label className="text-[11px] font-bold text-slate-600 tracking-wide">{t(lang, "amount")}</label>
          <div className="relative">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-600 text-sm font-semibold select-none">K</span>
            <input
              type="number"
              value={amount}
              onChange={e => setAmount(e.target.value)}
              onKeyDown={e => e.key === "Enter" && addItem()}
              placeholder="0"
              className="w-full rounded-xl border pl-8 pr-3 py-3 text-base font-semibold outline-none tabular-nums bg-slate-50 border-slate-200 text-slate-900 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 placeholder:text-slate-500"
            />
          </div>
        </div>

        {/* Add button */}
        <div className="flex flex-col gap-1.5">
          <label aria-hidden="true" className="text-[11px] font-bold text-transparent tracking-wide select-none">{t(lang, "add")}</label>
          <button
            type="button"
            onClick={addItem}
            className="h-[50px] px-4 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold text-sm transition-colors flex items-center gap-1.5"
          >
            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
            </svg>
            {t(lang, "add")}
          </button>
        </div>
        </div>
      </div>

      {name.trim() && !profileId && (
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" className="size-4 accent-blue-600" checked={createDebtProfile}
            onChange={event => setCreateDebtProfile(event.target.checked)} />
          {t(lang, "expenseDebtProfile")}
        </label>
      )}

      {/* Linked profile: payment/debt toggle */}
      {profileId && (
        <div className="bg-blue-500/10 border border-blue-500/20 rounded-xl px-3 py-2.5 space-y-2">
          <p className="text-[11px] font-bold text-blue-700">{t(lang, "linkedToDebt")}</p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setTxnType("debt")}
              className={`flex-1 py-1.5 rounded-xl text-[11px] font-bold border transition-all ${
                txnType === "debt"
                  ? "bg-red-500 text-white border-red-500"
                  : "bg-transparent text-slate-600 border-slate-200 hover:text-slate-700"
              }`}
            >
              {t(lang, "addDebtIncrease")}
            </button>
            <button
              type="button"
              onClick={() => setTxnType("payment")}
              className={`flex-1 py-1.5 rounded-xl text-[11px] font-bold border transition-all ${
                txnType === "payment"
                  ? "bg-emerald-500 text-white border-emerald-500"
                  : "bg-transparent text-slate-600 border-slate-200 hover:text-slate-700"
              }`}
            >
              {t(lang, "paymentReduce")}
            </button>
          </div>
        </div>
      )}

      {/* Item list */}
      {items.length > 0 && (
        <div className="rounded-xl border border-slate-200 overflow-hidden">
          {items.map((item, idx) => (
            <div key={idx} className={["flex items-center justify-between px-4 py-2.5 text-sm bg-white", idx > 0 ? "border-t border-slate-200" : ""].join(" ")}>
              <div className="flex items-center gap-2 min-w-0">
                <div className="min-w-0">
                  <span className="block font-medium text-slate-700 truncate">{item.name}</span>
                  {item.note && <span className="block text-[11px] text-slate-600 truncate">{item.note}</span>}
                </div>
                {(item.profileId || item.createDebtProfile) && (
                  <span className={`text-[9px] font-bold rounded px-1 py-0.5 shrink-0 ${
                    item.txnType === "debt" ? "bg-red-500/20 text-red-700" : "bg-emerald-500/20 text-emerald-700"
                  }`}>
                    {item.txnType === "debt" ? t(lang, "debtTag") : t(lang, "payTag")}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <span className={`font-semibold tabular-nums ${item.txnType === "payment" ? "text-emerald-700" : "text-red-700"}`}>
                  {item.txnType === "payment" ? "+" : "−"}{fmt(n(item.amount))} MMK
                </span>
                <button
                  type="button"
                  onClick={() => removeItem(idx)}
                  aria-label={t(lang, "removeThing", { x: item.name })}
                  className="w-6 h-6 flex items-center justify-center rounded-full bg-red-500/10 text-red-700 hover:bg-red-500/20 transition-colors"
                >
                  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>
            </div>
          ))}
          <div className="bg-slate-100 border-t border-slate-200 px-4 py-2.5 space-y-1">
            {totalIncome > 0 && (
              <div className="flex justify-between items-center">
                <span className="text-xs font-bold text-emerald-600 tracking-wider">{t(lang, "income")}</span>
                <span className="text-sm font-bold text-emerald-700 tabular-nums">+{fmt(totalIncome)} MMK</span>
              </div>
            )}
            {totalCosts > 0 && (
              <div className="flex justify-between items-center">
                <span className="text-xs font-bold text-slate-600 tracking-wider">{t(lang, "costs")}</span>
                <span className="text-sm font-bold text-red-700 tabular-nums">−{fmt(totalCosts)} MMK</span>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Login screen ─────────────────────────────────────────────────────────────
const MIN_STAFF_PASSWORD = 6;
const LOGIN_FIELD_CLS = "w-full bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 text-base sm:text-sm font-medium text-slate-900 focus:outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 transition-all placeholder:text-slate-500";
const LOGIN_LABEL_CLS = "block text-xs font-semibold text-slate-600 tracking-wider mb-1.5";

type LoginStep = "email" | "password" | "create";

// Email first; then the password — or, the first time, choosing one.
// Supabase Auth checks the password; the staff-auth function only creates the
// login, and only for an email on the STM Daily allowlist with no login yet.
function LoginScreen({ onSignedIn, onDenied, lang, setLang }: {
  onSignedIn: (email: string, userId: string) => void;
  onDenied: (email: string) => void;
  lang: Lang; setLang: (l: Lang) => void;
}) {
  const [step, setStep] = useState<LoginStep>("email");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPw, setConfirmPw] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const mail = email.trim().toLowerCase();

  async function signIn() {
    const { data, error: err } = await authClient.auth.signInWithPassword({ email: mail, password });
    if (err || !data.user) {
      const msg = err?.message ?? "";
      setError(/invalid login/i.test(msg) ? t(lang, "errWrongPw")
        : !navigator.onLine || /fetch|network/i.test(msg) ? t(lang, "errNoInternet")
        : lang === "my" ? t(lang, "errSignIn") : msg || t(lang, "errSignIn"));
      return;
    }
    onSignedIn(mail, data.user.id);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (step === "email") {
      if (!mail.includes("@")) { setError(t(lang, "errEmail")); return; }
      setBusy(true);
      try {
        const { state } = await staffAuth<{ state: StaffLoginState }>({ action: "status", email: mail });
        if (state === "not_allowed") { onDenied(mail); return; }
        setPassword(""); setConfirmPw(""); setShow(false);
        setStep(state === "has_password" ? "password" : "create");
      } catch (err) {
        setError(localizeError(lang, (err as Error).message));
      } finally {
        setBusy(false);
      }
      return;
    }
    if (step === "create") {
      if (password.length < MIN_STAFF_PASSWORD) { setError(t(lang, "errPwShort", { n: MIN_STAFF_PASSWORD })); return; }
      if (password !== confirmPw) { setError(t(lang, "errPwMatch")); return; }
      setBusy(true);
      try {
        await staffAuth({ action: "set_password", email: mail, password });
      } catch (err) {
        setError(localizeError(lang, (err as Error).message));
        setBusy(false);
        return;
      }
      await signIn();
      setBusy(false);
      return;
    }
    setBusy(true);
    await signIn();
    setBusy(false);
  }

  const eye = (
    <button type="button" onClick={() => setShow(v => !v)} aria-label={show ? t(lang, "hidePw") : t(lang, "showPw")}
      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-600 hover:text-slate-900 p-1">
      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
        {show
          ? <path strokeLinecap="round" strokeLinejoin="round" d="M3 3l18 18M10.6 10.6a2 2 0 002.8 2.8M9.9 5.1A9.5 9.5 0 0112 5c5 0 9 4.5 10 7-.4 1-1.2 2.3-2.4 3.6M6.1 6.1C4.2 7.4 2.8 9.4 2 12c1 2.5 5 7 10 7 1.7 0 3.3-.5 4.6-1.3" />
          : <><path strokeLinecap="round" strokeLinejoin="round" d="M2 12c1-2.5 5-7 10-7s9 4.5 10 7c-1 2.5-5 7-10 7S3 14.5 2 12z" /><circle cx="12" cy="12" r="3" /></>}
      </svg>
    </button>
  );

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center px-4 pt-16 pb-8">
      <div className="absolute top-4 right-4">
        <LangToggle lang={lang} setLang={setLang} />
      </div>
      <div className="mb-8 text-center">
        <img src={stmLogo} alt="Shwe Thazin Moe" width={1200} height={670} className="mx-auto mb-4 h-auto w-52 rounded-2xl" />
        <h1 className="text-3xl font-bold text-slate-900 tracking-tight">STM Daily</h1>
        <p className="text-sm text-slate-600 mt-1">{t(lang, "appTagline")}</p>
      </div>

      <form onSubmit={handleSubmit} className="w-full max-w-sm bg-white rounded-2xl border border-slate-200 p-6 sm:p-8">
        {step === "email" ? (
          <>
            <h2 className="text-lg font-bold text-slate-900 mb-1">{t(lang, "signInTitle")}</h2>
            <p className="text-sm text-slate-600 mb-6">{t(lang, "loginIntro")}</p>

            <label htmlFor="login-email" className={LOGIN_LABEL_CLS}>{t(lang, "workEmail")}</label>
            <input
              id="login-email"
              type="email"
              value={email}
              onChange={e => { setEmail(e.target.value); setError(""); }}
              placeholder="you@company.com"
              autoComplete="username"
              className={LOGIN_FIELD_CLS}
              autoFocus
              required
            />
          </>
        ) : (
          <>
            <h2 className="text-lg font-bold text-slate-900 mb-1">{t(lang, step === "create" ? "createPassword" : "enterPassword")}</h2>
            <p className="text-sm text-slate-600 mb-5">
              {step === "create" ? t(lang, "firstTimeHelp", { n: MIN_STAFF_PASSWORD }) : t(lang, "welcomeBack")}
            </p>

            <div className="flex items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded-xl px-4 py-2.5 mb-4">
              <span className="text-sm text-slate-700 truncate">{mail}</span>
              <button type="button" onClick={() => { setStep("email"); setError(""); setPassword(""); setConfirmPw(""); }}
                className="text-xs font-semibold text-blue-700 hover:text-blue-700 shrink-0">{t(lang, "change")}</button>
            </div>

            <label htmlFor="login-password" className={LOGIN_LABEL_CLS}>{t(lang, "password")}</label>
            <div className="relative">
              <input
                id="login-password"
                type={show ? "text" : "password"}
                value={password}
                onChange={e => { setPassword(e.target.value); setError(""); }}
                autoComplete={step === "create" ? "new-password" : "current-password"}
                className={`${LOGIN_FIELD_CLS} pr-11`}
                autoFocus
                required
              />
              {eye}
            </div>

            {step === "create" && (
              <>
                <label htmlFor="login-confirm" className={`${LOGIN_LABEL_CLS} mt-4`}>{t(lang, "confirmPassword")}</label>
                <input
                  id="login-confirm"
                  type={show ? "text" : "password"}
                  value={confirmPw}
                  onChange={e => { setConfirmPw(e.target.value); setError(""); }}
                  autoComplete="new-password"
                  className={LOGIN_FIELD_CLS}
                  required
                />
              </>
            )}
          </>
        )}

        {error && <p role="alert" className="text-xs text-red-700 mt-2">{error}</p>}

        <button
          type="submit"
          disabled={busy}
          className="mt-5 w-full flex items-center justify-center gap-2 bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white font-bold rounded-2xl py-4 text-base transition-colors"
        >
          {busy && <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />}
          {step === "email" ? t(lang, "continueBtn") : step === "create" ? t(lang, "savePwSignIn") : t(lang, "signIn")}
        </button>
        {step === "password" && (
          <p className="text-xs text-slate-600 mt-3 text-center">{t(lang, "forgotPw")}</p>
        )}
      </form>
      <p className="text-xs text-slate-500 mt-6">{t(lang, "confidential")}</p>
    </div>
  );
}

// ─── Checking screen ──────────────────────────────────────────────────────────
function CheckingScreen({ lang }: { lang: Lang }) {
  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center">
      <div className="text-center">
        <div className="w-12 h-12 border-4 border-slate-200 border-t-blue-500 rounded-full animate-spin mx-auto mb-4" />
        <p className="text-slate-600 font-semibold">{t(lang, "verifying")}</p>
      </div>
    </div>
  );
}

// ─── Access Denied screen ─────────────────────────────────────────────────────
function DeniedScreen({ email, onBack, lang }: { email: string; onBack: () => void; lang: Lang }) {
  return (
    <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center px-4 text-center">
      <div className="w-20 h-20 rounded-3xl bg-red-500/10 flex items-center justify-center mb-6">
        <svg className="w-10 h-10 text-red-700" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M18.364 18.364A9 9 0 005.636 5.636m12.728 12.728A9 9 0 015.636 5.636m12.728 12.728L5.636 5.636" />
        </svg>
      </div>
      <h1 className="text-3xl font-bold text-slate-900 mb-2">{t(lang, "accessNotGranted")}</h1>
      <p className="text-slate-600 text-sm mb-1">
        {tBold(lang, "notOnList", "email", email, "font-semibold text-slate-700")}
      </p>
      <p className="text-slate-600 text-sm mb-8">{t(lang, "contactManager")}</p>
      <button
        onClick={onBack}
        className="bg-white border border-slate-200 hover:border-slate-400 text-slate-700 hover:text-slate-900 font-bold rounded-xl px-8 py-3 text-sm transition-colors"
      >
        {t(lang, "tryDifferent")}
      </button>
    </div>
  );
}

// ─── Shift form ───────────────────────────────────────────────────────────────
function ShiftForm({ employeeName, onSubmit, onLogout, onBack, lang, setLang, initialData }: {
  employeeName: string;
  onSubmit: (data: FormData, grandTotal: number, difference: number) => void;
  onLogout: () => void;
  onBack: () => void;
  lang: Lang; setLang: (l: Lang) => void;
  initialData?: FormData;
}) {
  const [form, setForm] = useState<FormData>(() => {
    if (initialData) return initialData;
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const localDt = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
    // Pre-fill prices from App Settings defaults — staff can still edit every field.
    const cfg = loadConfig();
    return {
      ...EMPTY,
      shiftDate: localDt,
      fuel92: { ...EMPTY.fuel92, price: cfg.price92 },
      fuel92New: { ...EMPTY.fuel92New, price: cfg.price92 },
      fuel92NewOpen: loadNewPumpOpen(),
      fuel95: { ...EMPTY.fuel95, price: cfg.price95 },
      premiumDiesel: { ...EMPTY.premiumDiesel, price: cfg.pricePD },
      diesel: { ...EMPTY.diesel, price: cfg.priceHSD },
    };
  });

  // Typed values are never overwritten — only an empty or calculated box is filled (see linkFields)
  const setFuelField = useCallback((
    key: "fuel92" | "fuel92New" | "fuel95" | "premiumDiesel",
    field: FuelField,
    val: string,
  ) => {
    setForm(f => ({ ...f, [key]: linkFields(f[key] as FuelRow, FUEL_LINK, field, val, FUEL_FMT) }));
  }, []);

  // Totals are the entered totalAmount directly; Fuel 92 adds up every open pump
  const t92   = fuel92Pumps(form).reduce((s, p) => s + n(p.row.totalAmount), 0);
  const t95   = n(form.fuel95.totalAmount);
  const tPD   = n(form.premiumDiesel.totalAmount);
  // Liters: use the stored (entered or auto-calculated) value
  const l92   = fuel92Pumps(form).reduce((s, p) => s + n(p.row.liters), 0);
  const l95   = n(form.fuel95.liters);
  const lPD   = n(form.premiumDiesel.liters);

  const tPipa           = form.pipa.reduce((s, item) => s + pipaItemTotal(item), 0);
  const tJelly          = form.jellyCan.reduce((s, item) => s + jellyItemTotal(item), 0);
  const tD              = n(form.diesel.cash);
  const grandTotal      = t92 + t95 + tPD + tPipa + tJelly + tD;
  const actualCash      = n(form.actualCash);
  const totalDeductions = form.expenses.reduce((s, i) => s + (i.txnType !== "payment" ? n(i.amount) : 0), 0);
  const totalIncome     = form.expenses.reduce((s, i) => s + (i.txnType === "payment"  ? n(i.amount) : 0), 0);
  const totalExp        = totalDeductions;
  // Every product, Pipa and Jelly Can included, is expected in cash
  // Pipa + Jelly Can: sales count the full total; the till holds what was actually paid
  const pjAdjust        = pipaJellyCash(tPipa + tJelly, form.pipaJellyPay) - (tPipa + tJelly);
  const netExpected     = grandTotal - totalDeductions + totalIncome + pjAdjust;
  const difference      = actualCash - netExpected;

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    onSubmit(form, grandTotal, difference);
  }

  function openNewPump() {
    saveNewPumpOpen(true);
    setForm(f => ({ ...f, fuel92NewOpen: true }));
  }

  async function closeNewPump() {
    const r = form.fuel92New;
    if ((n(r.totalAmount) > 0 || n(r.liters) > 0)
        && !(await confirmDialog(t(lang, "closeNewPumpQ"), { lang, theme: "light", danger: true, confirmLabel: lang === "my" ? "ပိတ်ရန်" : "Close" }))) return;
    saveNewPumpOpen(false);
    // Clear it, so nothing hidden is ever counted; keep the price for next time.
    setForm(f => ({ ...f, fuel92NewOpen: false, fuel92New: { ...EMPTY.fuel92New, price: f.fuel92New.price } }));
  }

  return (
    <div className="min-h-screen bg-slate-50">
      {/* Phones: two rows (identity + language, then date + actions) so nothing
          forces the page wider than the screen. md+: one row as before. */}
      <div className="sticky top-0 z-10 bg-white border-b border-slate-200 px-4 py-3 flex flex-col gap-2.5 md:flex-row md:items-center md:gap-3">
        <div className="flex items-center gap-3 min-w-0 md:flex-1">
          <img src={stmIcon} alt="" className="size-8 shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="text-xs text-slate-600 font-semibold tracking-wide">STM Daily</p>
            <p className="text-sm font-bold text-slate-900 capitalize truncate">{t(lang, "shiftReportOf", { name: employeeName })}</p>
          </div>
          <div className="shrink-0">
            <LangToggle lang={lang} setLang={setLang} />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 md:flex-nowrap md:shrink-0">
          <input
            type="datetime-local"
            value={form.shiftDate}
            onChange={e => setForm(f => ({ ...f, shiftDate: e.target.value }))}
            aria-label={t(lang, "shiftDateTime")}
            className="flex-1 min-w-[10rem] md:flex-none text-xs text-slate-600 bg-white border border-slate-200 hover:border-slate-400 focus:border-blue-500 focus:outline-none rounded-lg px-2 py-1.5 cursor-pointer"
          />
          <button
            type="button"
            onClick={onBack}
            aria-label={t(lang, "switchMode")}
            className="shrink-0 whitespace-nowrap text-xs text-slate-600 hover:text-slate-900 font-semibold border border-slate-200 hover:border-slate-400 rounded-lg px-2.5 py-1.5 transition-colors"
          >
            <span className="md:hidden">{t(lang, "modeShort")}</span>
            <span className="hidden md:inline">{t(lang, "switchModeLong")}</span>
          </button>
          <button
            type="button"
            onClick={onLogout}
            className="shrink-0 whitespace-nowrap text-xs text-slate-600 hover:text-slate-900 font-semibold border border-slate-200 hover:border-slate-400 rounded-lg px-2.5 py-1.5 transition-colors"
          >
            {t(lang, "switchUser")}
          </button>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="max-w-2xl mx-auto px-4 py-6 space-y-4">
        <div>
          <h3 className="text-xs font-bold text-slate-600 tracking-wide mb-3">{t(lang, "fuelProducts")}</h3>
          {/* Fuel rows — full-width vertical stack */}
          <div className="space-y-3">
            <Fuel92Card normal={form.fuel92} fresh={form.fuel92New} newOpen={form.fuel92NewOpen} total={t92}
              onField={setFuelField} onOpenNew={openNewPump} onCloseNew={closeNewPump} lang={lang} />
            <ProductCard label={t(lang, "fuel95")} badge="95" accentText="text-emerald-700" accentBorder="border-l-emerald-500"
              totalAmount={form.fuel95.totalAmount} price={form.fuel95.price} liters={form.fuel95.liters} auto={form.fuel95.auto} total={t95}
              onTotalAmount={v => setFuelField("fuel95", "totalAmount", v)} onPrice={v => setFuelField("fuel95", "price", v)} onLiters={v => setFuelField("fuel95", "liters", v)} lang={lang} />
            <ProductCard label={t(lang, "premiumDiesel")} badge="PD" accentText="text-purple-700" accentBorder="border-l-purple-500"
              totalAmount={form.premiumDiesel.totalAmount} price={form.premiumDiesel.price} liters={form.premiumDiesel.liters} auto={form.premiumDiesel.auto} total={tPD}
              onTotalAmount={v => setFuelField("premiumDiesel", "totalAmount", v)} onPrice={v => setFuelField("premiumDiesel", "price", v)} onLiters={v => setFuelField("premiumDiesel", "liters", v)} lang={lang} />
          </div>
          <div className="space-y-3 mt-3">
            <PipaPanel
              items={form.pipa}
              onChange={items => setForm(f => ({ ...f, pipa: items }))} lang={lang} />
            <JellyCanPanel
              items={form.jellyCan}
              onChange={items => setForm(f => ({ ...f, jellyCan: items }))} lang={lang} />
            <PipaJellySummary pipa={form.pipa} jelly={form.jellyCan} lang={lang}
              pay={form.pipaJellyPay ?? EMPTY.pipaJellyPay!}
              onPay={p => setForm(f => ({ ...f, pipaJellyPay: p }))} />

            {/* Diesel — cash only */}
            <div className="bg-white rounded-2xl border border-slate-200 border-l-4 border-l-orange-500 overflow-hidden">
              <div className="px-5 pt-4 pb-2 flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <span className="text-[11px] font-black px-2 py-0.5 rounded-md bg-slate-100 text-orange-700">D</span>
                  <span className="text-sm font-bold text-slate-900 tracking-wide">{t(lang, "diesel")}</span>
                </div>
                {tD > 0 && <span className="text-base font-bold tabular-nums text-orange-700">{fmt(tD)} <span className="text-slate-600 text-xs font-normal">MMK</span></span>}
              </div>
              <div className="px-5 pb-5 grid grid-cols-2 gap-4">
                <GoldInput label={t(lang, "cashAmount")} value={form.diesel.cash} onChange={v => setForm(f => ({ ...f, diesel: { ...f.diesel, cash: v } }))} prefix="K" />
                <GoldInput label={t(lang, "pricePerL")} value={form.diesel.price} onChange={v => setForm(f => ({ ...f, diesel: { ...f.diesel, price: v } }))} prefix="K" />
              </div>
            </div>
          </div>
        </div>

        {/* Grand Total */}
        <div className="bg-white border border-slate-200 rounded-2xl p-5">
          <p className="text-xs font-bold text-slate-600 tracking-wide">{t(lang, "grandTotalLabel")}</p>
          <p className="text-3xl font-bold mt-1.5 text-slate-900 tabular-nums">{fmt(grandTotal)} <span className="text-base font-normal text-slate-600">MMK</span></p>
        </div>

        {/* Cash Summary */}
        <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
          <h3 className="text-xs font-bold text-slate-600 tracking-wide">{t(lang, "cashSummary")}</h3>

          {/* Expenses — itemized */}
          <div>
            <p className="text-xs font-semibold text-slate-600 tracking-wider mb-2">{t(lang, "operationalExpenses")}</p>
            <ExpensesPanel items={form.expenses} onChange={items => setForm(f => ({ ...f, expenses: items }))} lang={lang} />
          </div>

          {pjAdjust !== 0 && (
            <div className="flex items-center justify-between rounded-xl px-4 py-2.5 border border-slate-200">
              <span className="text-xs font-semibold text-slate-600">{t(lang, pjAdjust < 0 ? "pjUnpaidLine" : "pjAdvanceLine")}</span>
              <span className={`text-sm font-bold tabular-nums ${pjAdjust < 0 ? "text-amber-700" : "text-sky-700"}`}>{pjAdjust < 0 ? "−" : "+"}{fmt(Math.abs(pjAdjust))} MMK</span>
            </div>
          )}
          <div className="flex items-center justify-between bg-slate-100 rounded-xl px-4 py-2.5 border border-slate-200">
            <span className="text-xs font-semibold text-slate-600">{t(lang, "netExpected")}</span>
            <span className="text-sm font-bold text-slate-900 tabular-nums">{fmt(netExpected)} MMK</span>
          </div>
          <GoldInput label={t(lang, "actualCash")} value={form.actualCash} onChange={v => setForm(f => ({ ...f, actualCash: v }))} placeholder="0" prefix="K" />
          <div className={["flex items-center justify-between rounded-xl px-4 py-3 border",
            difference === 0 ? "bg-slate-100 border-slate-200" : difference > 0 ? "bg-emerald-500/10 border-emerald-500/30" : "bg-red-500/10 border-red-500/30"
          ].join(" ")}>
            <span className="text-xs font-bold tracking-wider text-slate-600">{t(lang, "difference")}</span>
            <span className={["text-base font-bold tabular-nums",
              difference === 0 ? "text-slate-600" : difference > 0 ? "text-emerald-700" : "text-red-700"
            ].join(" ")}>
              {form.actualCash ? fmtSigned(difference) : "—"}
            </span>
          </div>
        </div>

        <button type="submit"
          className="w-full bg-blue-600 hover:bg-blue-500 text-white font-bold rounded-2xl py-4 text-base transition-colors mt-2">
          {t(lang, "reviewSubmit")}
        </button>
      </form>
    </div>
  );
}

// ─── Confirm screen ───────────────────────────────────────────────────────────
function ConfirmScreen({ employeeName, email, form, grandTotal, difference, onConfirm, onBack, submitting, lang }: {
  employeeName: string; email: string; form: FormData; grandTotal: number; difference: number;
  onConfirm: () => void; onBack: () => void; submitting: boolean; lang: Lang;
}) {
  const pumps92 = fuel92Pumps(form);
  const t92   = pumps92.reduce((s, p) => s + n(p.row.totalAmount), 0);
  const t95   = n(form.fuel95.totalAmount);
  const tPD   = n(form.premiumDiesel.totalAmount);
  const l92   = pumps92.reduce((s, p) => s + fuelRowLiters(p.row), 0);
  const l95   = n(form.fuel95.liters)        || (n(form.fuel95.price)        > 0 ? t95 / n(form.fuel95.price)        : 0);
  const lPD   = n(form.premiumDiesel.liters) || (n(form.premiumDiesel.price) > 0 ? tPD / n(form.premiumDiesel.price) : 0);
  const tPipa           = form.pipa.reduce((s, item) => s + pipaItemTotal(item), 0);
  const tJelly          = form.jellyCan.reduce((s, item) => s + jellyItemTotal(item), 0);
  const tD              = n(form.diesel.cash);
  const totalDeductions = form.expenses.reduce((s, i) => s + (i.txnType !== "payment" ? n(i.amount) : 0), 0);
  const totalIncome     = form.expenses.reduce((s, i) => s + (i.txnType === "payment"  ? n(i.amount) : 0), 0);
  const totalExp        = totalDeductions;
  const actualCash      = n(form.actualCash);
  const pjPay           = form.pipaJellyPay;
  const pjAdjust        = pipaJellyCash(tPipa + tJelly, pjPay) - (tPipa + tJelly);

  const rows = [
    // With the new pump open, each pump gets its own line (empty ones are hidden below).
    ...(pumps92.length > 1
      ? pumps92.map(p => ({
          label: `${t(lang, "fuel92")} · ${t(lang, p.key === "new" ? "newPump" : "normalPump")}`,
          liters: fuelRowLiters(p.row), price: p.row.price, total: n(p.row.totalAmount), color: "text-blue-700",
        }))
      : [{ label: t(lang, "fuel92"), liters: l92, price: form.fuel92.price, total: t92, color: "text-blue-700" }]),
    { label: t(lang, "fuel95"),        liters: l95,  price: form.fuel95.price,         total: t95,   color: "text-emerald-700" },
    { label: t(lang, "premiumDiesel"), liters: lPD,  price: form.premiumDiesel.price,  total: tPD,   color: "text-purple-700" },
  ];

  return (
    <div className="min-h-screen bg-slate-50">
      <div className="sticky top-0 z-10 bg-white border-b border-slate-200 px-4 py-3 flex items-center gap-3">
        <button onClick={onBack} className="text-slate-600 hover:text-slate-900 text-sm font-semibold flex items-center gap-1 transition-colors">{t(lang, "back")}</button>
        <p className="text-sm font-bold text-slate-900 mx-auto">{t(lang, "reviewSubmission")}</p>
        <div className="w-14" />
      </div>
      <div className="max-w-2xl mx-auto px-4 py-6 space-y-4">
        <div className="bg-white border border-slate-200 rounded-2xl p-5 flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-blue-600/20 flex items-center justify-center">
            <span className="text-lg font-bold text-blue-700">{employeeName[0].toUpperCase()}</span>
          </div>
          <div>
            <p className="font-bold text-slate-900 capitalize">{employeeName}</p>
            <p className="text-xs text-slate-600">{email} · {(form.shiftDate ? new Date(form.shiftDate) : new Date()).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</p>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200"><h3 className="text-xs font-bold text-slate-600 tracking-wide">{t(lang, "products")}</h3></div>
          <div className="divide-y divide-slate-200">
            {rows.map(r => r.total > 0 && (
              <div key={r.label} className="px-4 py-3 flex items-center justify-between">
                <div>
                  <p className="text-sm font-semibold text-slate-900">{r.label}</p>
                  <p className="text-xs text-slate-600">{t(lang, "litersAtPrice", { l: r.liters.toLocaleString("en-US", { maximumFractionDigits: 2 }), p: fmt(n(r.price)) })}</p>
                </div>
                <p className={`text-sm font-bold ${r.color}`}>{fmt(r.total)} MMK</p>
              </div>
            ))}
            {form.pipa.map((item, i) => {
              const containers = n(item.containers);
              const price = n(item.price);
              const total = pipaItemTotal(item);
              if (total <= 0) return null;
              return (
                <div key={`pipa-${i}`} className="px-4 py-3 flex items-center justify-between">
                  <div>
                    <p className="text-sm font-semibold text-slate-900">
                      {t(lang, "pipa")} · <span className="text-amber-700">{t(lang, PRODUCT_KEY[item.product])}</span>
                    </p>
                    {containers > 0 && (
                      <p className="text-xs text-slate-600">
                        {t(lang, "containersLine", { c: containers, l: (containers * pipaLiters(item)).toLocaleString("en-US", { maximumFractionDigits: 2 }), p: fmt(price) })}
                      </p>
                    )}
                  </div>
                  <p className="text-sm font-bold text-amber-700">{fmt(total)} MMK</p>
                </div>
              );
            })}
            {form.jellyCan.map((item, i) => {
              const pieces = n(item.pieces);
              const litersPerCan = n(item.liters);
              const price = n(item.price);
              const total = jellyItemTotal(item);
              const totalLiters = pieces * litersPerCan;
              if (total <= 0) return null;
              return (
                <div key={`jelly-${i}`} className="px-4 py-3 flex items-center justify-between">
                  <div>
                    <p className="text-sm font-semibold text-slate-900">
                      {t(lang, "jellyCan")} · <span className="text-teal-700">{t(lang, PRODUCT_KEY[item.product])}</span>
                    </p>
                    {pieces > 0 && (
                      <p className="text-xs text-slate-600">
                        {t(lang, "jellyLine", { c: pieces, lpc: litersPerCan, l: totalLiters.toLocaleString("en-US", { maximumFractionDigits: 2 }), p: fmt(price) })}
                      </p>
                    )}
                  </div>
                  <p className="text-sm font-bold text-teal-700">{fmt(total)} MMK</p>
                </div>
              );
            })}
            {tPipa + tJelly > 0 && (
              <div className="px-4 py-3 flex items-start justify-between gap-3" data-testid="review-pj-payment">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-slate-900">{t(lang, "pjPayment")} · {t(lang, pjPay?.mode === "partial" ? "pjPartial" : pjPay?.mode === "advance" ? "pjAdvance" : "pjFull")}</p>
                  {pjPay && pjPay.mode !== "full" && pjPay.note.trim() && <p className="text-xs text-slate-600 break-words">{pjPay.note.trim()}</p>}
                </div>
                <p className="text-sm font-bold text-slate-800 tabular-nums whitespace-nowrap">{fmt(pipaJellyCash(tPipa + tJelly, pjPay))} MMK</p>
              </div>
            )}
            {tD > 0 && (
              <div className="px-4 py-3 flex items-center justify-between">
                <div>
                  <p className="text-sm font-semibold text-slate-900">{t(lang, "diesel")}</p>
                  <p className="text-xs text-slate-600">{t(lang, "cashOnly", { p: fmt(n(form.diesel.price)) })}</p>
                </div>
                <p className="text-sm font-bold text-orange-700">{fmt(tD)} MMK</p>
              </div>
            )}
          </div>
        </div>

        {/* Expenses breakdown */}
        {form.expenses.length > 0 && (
          <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200"><h3 className="text-xs font-bold text-slate-600 tracking-wide">{t(lang, "expenses")}</h3></div>
            <div className="divide-y divide-slate-200">
              {form.expenses.map((exp, idx) => (
                <div key={idx} className="px-4 py-3 flex justify-between gap-3 text-sm">
                  <span className="text-slate-600 min-w-0">{exp.name}{exp.note && <span className="block text-[11px] text-slate-600 break-words">{exp.note}</span>}</span>
                  <span className={`font-semibold ${exp.txnType === "payment" ? "text-emerald-700" : "text-red-700"}`}>
                    {exp.txnType === "payment" ? "+" : "−"}{fmt(n(exp.amount))} MMK
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200"><h3 className="text-xs font-bold text-slate-600 tracking-wide">{t(lang, "cashSummary")}</h3></div>
          <div className="divide-y divide-slate-200">
            <div className="px-4 py-3 flex justify-between text-sm"><span className="text-slate-600">{t(lang, "grandTotalShort")}</span><span className="font-bold text-slate-900 tabular-nums">{fmt(grandTotal)} MMK</span></div>
            {totalIncome > 0 && (
              <div className="px-4 py-3 flex justify-between text-sm"><span className="text-slate-600">{t(lang, "paymentIncome")}</span><span className="font-semibold text-emerald-700 tabular-nums">+{fmt(totalIncome)} MMK</span></div>
            )}
            {pjAdjust !== 0 && (
              <div className="px-4 py-3 flex justify-between text-sm"><span className="text-slate-600">{t(lang, pjAdjust < 0 ? "pjUnpaidLine" : "pjAdvanceLine")}</span><span className={`font-semibold tabular-nums ${pjAdjust < 0 ? "text-amber-700" : "text-sky-700"}`}>{pjAdjust < 0 ? "−" : "+"}{fmt(Math.abs(pjAdjust))} MMK</span></div>
            )}
            {totalDeductions > 0 && (
              <div className="px-4 py-3 flex justify-between text-sm"><span className="text-slate-600">{t(lang, "otherCosts")}</span><span className="font-semibold text-red-700 tabular-nums">−{fmt(totalDeductions)} MMK</span></div>
            )}
            <div className="px-4 py-3 flex justify-between text-sm"><span className="text-slate-600">{t(lang, "netExpected")}</span><span className="font-bold text-slate-900 tabular-nums">{fmt(grandTotal - totalDeductions + totalIncome + pjAdjust)} MMK</span></div>
            <div className="px-4 py-3 flex justify-between text-sm"><span className="text-slate-600">{t(lang, "actualCollected")}</span><span className="font-bold text-slate-900 tabular-nums">{fmt(actualCash)} MMK</span></div>
            <div className={["px-4 py-3 flex justify-between text-sm font-bold", difference === 0 ? "bg-slate-100" : difference > 0 ? "bg-emerald-500/10" : "bg-red-500/10"].join(" ")}>
              <span className={difference === 0 ? "text-slate-600" : difference > 0 ? "text-emerald-700" : "text-red-700"}>{t(lang, "difference")}</span>
              <span className={["text-base tabular-nums", difference === 0 ? "text-slate-600" : difference > 0 ? "text-emerald-700" : "text-red-700"].join(" ")}>{fmtSigned(difference)}</span>
            </div>
          </div>
        </div>

        <button onClick={onConfirm} disabled={submitting}
          className="w-full bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white font-bold rounded-2xl py-4 text-base transition-colors">
          {submitting ? t(lang, "submitting") : t(lang, "confirmSubmit")}
        </button>
      </div>
    </div>
  );
}

// ─── Success screen ───────────────────────────────────────────────────────────
function SuccessScreen({ employeeName, onNewShift, queuedItemId, lang }: { employeeName: string; onNewShift: () => void; queuedItemId: string | null; lang: Lang }) {
  const status = useQueueItemStatus(queuedItemId);
  return (
    <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center px-4 text-center">
      <div className="success-ring w-28 h-28 rounded-full bg-blue-600/20 border-2 border-blue-500/30 flex items-center justify-center mb-6">
        <svg className="w-14 h-14 text-blue-700" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
        </svg>
      </div>
      <h1 className="text-3xl font-bold text-slate-900 mb-2">{t(lang, "submitted")}</h1>
      <p className="text-sm text-slate-600 mb-4 capitalize">{tBold(lang, "savedFor", "name", employeeName, "text-slate-900")}</p>
      {status && (
        <div className="mb-8">
          {status === "synced" ? (
            <span className="inline-flex items-center gap-1.5 text-xs font-bold rounded-full px-3 py-1.5 bg-emerald-500/15 text-emerald-700">
              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
              </svg>
              {t(lang, "syncedLabel")}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-xs font-bold rounded-full px-3 py-1.5 bg-amber-500/15 text-amber-700">
              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 6v6l4 2M12 2a10 10 0 100 20A10 10 0 0012 2z" />
              </svg>
              {t(lang, "pendingSyncLabel")} — {t(lang, "savedOnDevice")}
            </span>
          )}
        </div>
      )}
      <div className="space-y-3 w-full max-w-xs">
        <button onClick={onNewShift}
          className="w-full bg-blue-600 hover:bg-blue-500 text-white font-bold rounded-2xl py-4 text-base transition-colors">
          {t(lang, "submitAnother")}
        </button>
        <p className="text-xs text-slate-600">STM Daily · {new Date().toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })}</p>
      </div>
    </div>
  );
}

// ─── App Config (localStorage) ────────────────────────────────────────────────
const CONFIG_KEY = "stm_app_config";
interface AppConfig { price92: string; pricePD: string; price95: string; priceHSD: string; }
const DEFAULT_CONFIG: AppConfig = { price92: "1200", pricePD: "1400", price95: "1350", priceHSD: "1100" };
function loadConfig(): AppConfig {
  try {
    const raw = localStorage.getItem(CONFIG_KEY);
    if (!raw) return { ...DEFAULT_CONFIG };
    return { ...DEFAULT_CONFIG, ...JSON.parse(raw) };
  } catch { return { ...DEFAULT_CONFIG }; }
}
function saveConfig(cfg: AppConfig) { localStorage.setItem(CONFIG_KEY, JSON.stringify(cfg)); }

// ─── Mode Select Screen ───────────────────────────────────────────────────────
function ModeSelectScreen({ employeeName, onShift, onChat, unread, onSettings, onLogout, lang, setLang }: {
  employeeName: string; onShift: () => void; onChat: () => void; unread: number;
  onSettings: () => void; onLogout: () => void; lang: Lang; setLang: (l: Lang) => void;
}) {
  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <div className="sticky top-0 z-10 bg-white border-b border-slate-200 px-4 py-3 flex items-center gap-3">
        <img src={stmIcon} alt="" className="size-8 shrink-0" />
        <div className="min-w-0">
          <p className="text-xs text-slate-600 font-semibold tracking-wide">STM Daily</p>
          <p className="truncate text-sm font-bold text-slate-900 capitalize">{employeeName}</p>
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <LangToggle lang={lang} setLang={setLang} />
          <button type="button" onClick={onSettings}
            className="w-8 h-8 flex items-center justify-center rounded-xl bg-white border border-slate-200 hover:border-slate-400 text-slate-600 hover:text-slate-900 transition-colors"
            title={t(lang, "appSettings")} aria-label={t(lang, "openSettings")}>
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
              <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
            </svg>
          </button>
          <button type="button" onClick={onLogout}
            className="text-xs text-slate-600 hover:text-slate-900 font-semibold border border-slate-200 hover:border-slate-400 rounded-lg px-2.5 py-1 transition-colors">
            {t(lang, "switchUser")}
          </button>
        </div>
      </div>

      <div className="flex-1 flex flex-col px-4 sm:px-6 py-6 sm:py-10 gap-3 max-w-xl mx-auto w-full">
        <h1 className="mb-2 text-2xl font-bold tracking-tight text-slate-900">{t(lang, "selectMode")}</h1>

        <button type="button" onClick={onShift}
          className="w-full bg-white border border-slate-200 hover:border-blue-300 hover:bg-blue-50 rounded-xl p-4 text-left transition-colors">
          <div className="flex items-start gap-4">
            <div className="size-10 rounded-lg bg-blue-50 flex items-center justify-center shrink-0">
              <svg className="w-6 h-6 text-blue-700" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 17v-2m3 2v-4m3 4v-6m2 10H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
              </svg>
            </div>
            <div>
              <p className="text-base font-bold text-slate-900">{t(lang, "shiftSubmission")}</p>
              <p className="text-sm text-slate-600 mt-0.5">{t(lang, "shiftSubmissionDesc")}</p>
            </div>
            <svg aria-hidden="true" className="ml-auto mt-2 size-4 shrink-0 text-slate-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" /></svg>
          </div>
        </button>

        <button type="button" onClick={onChat}
          aria-label={unread > 0 ? t(lang, "chatNewAria", { title: CHAT_STRINGS.title[lang], n: unread }) : CHAT_STRINGS.title[lang]}
          className="w-full bg-white border border-slate-200 hover:border-blue-300 hover:bg-blue-50 rounded-xl p-4 text-left transition-colors">
          <div className="flex items-start gap-4">
            <div className="relative size-10 rounded-lg bg-blue-50 flex items-center justify-center shrink-0">
              <svg className="w-6 h-6 text-emerald-700" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M8 10h8M8 14h5M21 12a8.5 8.5 0 01-12.4 7.6L3 21l1.4-5.6A8.5 8.5 0 1121 12z" />
              </svg>
              {unread > 0 && (
                <span className="absolute -top-1.5 -right-1.5 min-w-5 h-5 px-1 rounded-full bg-red-500 text-white text-[11px] font-bold flex items-center justify-center">
                  {unread > 99 ? "99+" : unread}
                </span>
              )}
            </div>
            <div>
              <p className="text-base font-bold text-slate-900">{CHAT_STRINGS.title[lang]}</p>
              <p className="text-sm text-slate-600 mt-0.5">{t(lang, "chatDesc")}</p>
            </div>
            <svg aria-hidden="true" className="ml-auto mt-2 size-4 shrink-0 text-slate-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" /></svg>
          </div>
        </button>

        <TelegramCard lang={lang} />
      </div>
    </div>
  );
}

// ─── App Settings Screen ───────────────────────────────────────────────────────
const SETTINGS_FIELD_CLS = "w-full bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 text-sm font-medium text-slate-900 focus:outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 transition-all placeholder:text-slate-500";
const SETTINGS_LABEL_CLS = "block text-xs font-semibold text-slate-600 tracking-wider mb-1.5";

// Hoisted to module scope so it keeps a stable component identity across
// re-renders — defining it inside AppSettingsScreen made React remount the
// <input> (and drop focus) on every keystroke, so only one digit could be
// typed before you had to click back into the field.
function PriceField({ label, value, onChange, placeholder }: {
  label: string; value: string; onChange: (val: string) => void; placeholder: string;
}) {
  return (
    <div>
      <label className={SETTINGS_LABEL_CLS}>{label}</label>
      <div className="relative">
        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-600 text-sm font-semibold select-none">K</span>
        <input type="number" value={value}
          onChange={e => onChange(e.target.value)}
          placeholder={placeholder} className={"pl-8 " + SETTINGS_FIELD_CLS} />
      </div>
    </div>
  );
}

function AppSettingsScreen({ onBack, lang }: { onBack: () => void; lang: Lang }) {
  const [cfg, setCfg] = useState<AppConfig>(loadConfig);
  const [saved, setSaved] = useState(false);

  function handleSave() { saveConfig(cfg); setSaved(true); setTimeout(() => setSaved(false), 2000); }

  function setField(field: keyof AppConfig, value: string) {
    setCfg(c => ({ ...c, [field]: value }));
  }

  return (
    <div className="min-h-screen bg-slate-50">
      <div className="sticky top-0 z-10 bg-white border-b border-slate-200 px-4 py-3 flex items-center">
        <button onClick={onBack} className="text-slate-600 hover:text-slate-900 text-sm font-semibold flex items-center gap-1 transition-colors">{t(lang, "back")}</button>
        <p className="text-sm font-bold text-slate-900 mx-auto">{t(lang, "appSettings")}</p>
        <div className="w-14" />
      </div>
      <div className="max-w-sm mx-auto px-4 py-8 space-y-5">
        <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
          <p className="text-xs font-bold text-slate-600 tracking-wide">{t(lang, "defaultPrices")}</p>
          <PriceField label={t(lang, "fuel92")} value={cfg.price92} onChange={v => setField("price92", v)} placeholder="1200" />
          <PriceField label={t(lang, "premiumDiesel")} value={cfg.pricePD} onChange={v => setField("pricePD", v)} placeholder="1400" />
          <PriceField label={t(lang, "fuel95")} value={cfg.price95} onChange={v => setField("price95", v)} placeholder="1350" />
          <PriceField label={t(lang, "diesel")} value={cfg.priceHSD} onChange={v => setField("priceHSD", v)} placeholder="1100" />
          <p className="text-xs text-slate-600">{t(lang, "autoFilled")}</p>
        </div>
        <button type="button" onClick={handleSave}
          className={`w-full font-bold rounded-2xl py-4 text-base transition-colors ${saved ? "bg-emerald-600 text-white" : "bg-blue-600 hover:bg-blue-500 text-white"}`}>
          {saved ? t(lang, "savedBang") : t(lang, "saveChanges")}
        </button>
      </div>
    </div>
  );
}

// ─── Sync status banner ─────────────────────────────────────────────────────
const OfflineIcon = () => (
  <svg className="w-3.5 h-3.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M8.5 16.5a5 5 0 017 0M5 12.5a10 10 0 0114 0M2 8.5a15 15 0 0120 0" />
    <circle cx="12" cy="20" r="1" fill="currentColor" stroke="none" />
    <path strokeLinecap="round" d="M2 2l20 20" />
  </svg>
);
const SyncingIcon = () => (
  <svg className="w-3.5 h-3.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M12 6v6l4 2M12 2a10 10 0 100 20A10 10 0 0012 2z" />
  </svg>
);
const SyncedIcon = () => (
  <svg className="w-3.5 h-3.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
  </svg>
);

function SyncStatusBanner({ isOnline, pendingCount, justSynced, lang }: { isOnline: boolean; pendingCount: number; justSynced: boolean; lang: Lang }) {
  if (isOnline && pendingCount === 0 && !justSynced) return null;

  let icon: React.ReactNode;
  let label: string;
  let className: string;
  if (!isOnline) {
    icon = <OfflineIcon />;
    label = pendingCount > 0
      ? `${t(lang, "offlineLabel")} — ${t(lang, pendingCount === 1 ? "offlineShiftsSaved1" : "offlineShiftsSavedN", { n: pendingCount })}`
      : t(lang, "offlineLabel");
    className = "bg-amber-500/15 text-amber-700 border border-amber-500/30";
  } else if (pendingCount > 0) {
    icon = <SyncingIcon />;
    label = `${t(lang, "pendingSyncLabel")} — ${t(lang, pendingCount === 1 ? "shifts1" : "shiftsN", { n: pendingCount })}`;
    className = "bg-blue-500/15 text-blue-700 border border-blue-500/30";
  } else {
    icon = <SyncedIcon />;
    label = t(lang, "syncedLabel");
    className = "bg-emerald-500/15 text-emerald-700 border border-emerald-500/30";
  }

  return (
    <div className="fixed bottom-20 inset-x-0 z-40 flex justify-center px-4 pointer-events-none">
      <div className={`flex items-center gap-1.5 text-xs font-bold rounded-full px-3.5 py-1.5 shadow-lg max-w-full pointer-events-auto ${className}`}>
        {icon}
        <span className="truncate">{label}</span>
      </div>
    </div>
  );
}

// ─── Session persistence ──────────────────────────────────────────────────────
const SESSION_KEY = "stm_daily_session";
const SESSION_DAYS = 30;

function saveSession(name: string, mail: string) {
  localStorage.setItem(SESSION_KEY, JSON.stringify({
    name, mail,
    expires: Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000,
  }));
}

function loadSession(): { name: string; mail: string } | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const { name, mail, expires } = JSON.parse(raw);
    if (!name || !mail || Date.now() > expires) { localStorage.removeItem(SESSION_KEY); return null; }
    return { name, mail };
  } catch { return null; }
}

function clearSession() { localStorage.removeItem(SESSION_KEY); }

// ─── Root App ─────────────────────────────────────────────────────────────────
export default function App() {
  // The signed-in staff member, read from this device's saved sign-in, so the
  // app still opens offline (shifts are queued and sent later, as before).
  const [staff, setStaff] = useState<{ id: string; email: string } | null>(() => storedStaffUser());
  const [screen, setScreen] = useState<Screen>(() => (storedStaffUser() ? "mode-select" : "login"));
  const [employeeName, setEmployeeName] = useState(() => {
    const u = storedStaffUser();
    if (!u) return "";
    const saved = loadSession();
    return saved?.mail === u.email ? saved.name : u.email.split("@")[0];
  });
  const [email, setEmail] = useState(() => storedStaffUser()?.email ?? "");
  const [formData, setFormData] = useState<FormData>(EMPTY);
  const [grandTotal, setGrandTotal] = useState(0);
  const [difference, setDifference] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [lastQueuedId, setLastQueuedId] = useState<string | null>(null);
  const confirmingRef = useRef(false);
  const { isOnline, pendingCount, justSynced } = useOfflineSync();
  const [lang, setLang] = useState<Lang>(() => {
    const saved = localStorage.getItem(LANG_KEY);
    return (saved === "en" ? "en" : "my") as Lang;   // Myanmar unless this phone chose English
  });

  const unread = useChatUnread(authClient, staff?.id ?? null, screen === "mode-select");
  // While the app is open, hand the chat's encryption key to teammates' new phones.
  useChatKeyMaintenance(authClient, staff?.id ?? null);

  async function signOutStaff() {
    await authClient.auth.signOut({ scope: "local" }).catch(() => {});
    // Offline, signOut can't reach the server and leaves the saved sign-in; drop it anyway.
    try { localStorage.removeItem(AUTH_STORAGE_KEY); } catch { /* storage blocked */ }
    setStaff(null);
  }

  useEffect(() => {
    // Email-only sign-ins from before passwords don't count any more.
    if (!storedStaffUser()) clearSession();

    // A password reset or revoked sign-in signs this device out.
    const { data: { subscription } } = authClient.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT") setStaff(null);
      else if (session?.user?.email) setStaff({ id: session.user.id, email: session.user.email.toLowerCase() });
    });

    // Opened with a saved sign-in: still on the STM Daily list, and still the same login?
    const u = storedStaffUser();
    if (u && navigator.onLine) {
      staffAuth<{ state: StaffLoginState }>({ action: "status", email: u.email })
        .then(({ state }) => {
          if (state === "not_allowed") { signOutStaff(); setEmail(u.email); setScreen("denied"); }
          else if (state === "needs_password") signOutStaff();   // their password was reset
        })
        .catch(() => { /* offline or a server hiccup: carry on */ });
    }
    return () => subscription.unsubscribe();
  }, []);

  // Signed out on a screen that needs the sign-in → back to sign-in. A shift
  // being filled in is left alone (it doesn't need the sign-in) until they leave it.
  useEffect(() => {
    if (!staff && (screen === "mode-select" || screen === "chat" || screen === "settings")) {
      clearSession();
      setEmployeeName("");
      setEmail("");
      setScreen("login");
    }
  }, [staff, screen]);

  function handleSignedIn(mail: string, userId: string) {
    const name = mail.split("@")[0];
    saveSession(name, mail);
    setStaff({ id: userId, email: mail });
    setEmployeeName(name);
    setEmail(mail);
    setScreen("mode-select");
  }

  function handleLogout() {
    signOutStaff();
    clearSession();
    setEmployeeName("");
    setEmail("");
    setFormData(EMPTY);
    setGrandTotal(0);
    setDifference(0);
    setScreen("login");
  }

  function handleFormSubmit(data: FormData, gt: number, diff: number) {
    setFormData(data);
    setGrandTotal(gt);
    setDifference(diff);
    setScreen("confirm");
  }

  async function handleConfirm() {
    if (confirmingRef.current) return; // guard against double-tap before React re-renders the disabled button
    confirmingRef.current = true;
    setSubmitting(true);
    setSubmitError("");

    // Fuel 92 is saved combined (what the CEO portal, FIFO profit and alerts read),
    // with the per-pump split alongside whenever the new pump was used.
    const pumps92 = fuel92Pumps(formData)
      .map(p => ({ pump: p.key, liters: fuelRowLiters(p.row), price: n(p.row.price), total: n(p.row.totalAmount) }))
      .filter(p => p.total > 0 || p.liters > 0);
    const t92   = pumps92.reduce((s, p) => s + p.total, 0);
    const l92   = pumps92.reduce((s, p) => s + p.liters, 0);
    const usedNewPump = pumps92.some(p => p.pump === "new");
    // One pump: its own price, exactly as before. Two pumps: the litre-weighted price, so litres × price = total.
    const p92   = usedNewPump && l92 > 0 ? Math.round((t92 / l92) * 100) / 100 : n(formData.fuel92.price);
    const t95   = n(formData.fuel95.totalAmount);
    const tPD   = n(formData.premiumDiesel.totalAmount);
    const l95   = n(formData.fuel95.liters)   > 0 ? n(formData.fuel95.liters)   : (n(formData.fuel95.price)   > 0 ? t95 / n(formData.fuel95.price)   : 0);
    const lPD   = n(formData.premiumDiesel.liters) > 0 ? n(formData.premiumDiesel.liters) : (n(formData.premiumDiesel.price) > 0 ? tPD / n(formData.premiumDiesel.price) : 0);
    const pipaItems = formData.pipa.map(item => ({
      product: item.product,
      containers: n(item.containers),
      liters_per_pipa: pipaLiters(item),
      price: n(item.price),
      total: pipaItemTotal(item),
    })).filter(item => item.containers > 0 || item.price > 0 || item.total > 0);
    const tPipa = pipaItems.reduce((s, item) => s + item.total, 0);
    const totalPipaContainers = pipaItems.reduce((s, item) => s + item.containers, 0);

    const jellyCanItems = formData.jellyCan.map(item => ({
      product: item.product,
      pieces: n(item.pieces),
      liters_per_can: n(item.liters),
      total_liters: n(item.pieces) * n(item.liters),
      price: n(item.price),
      total: jellyItemTotal(item),
    })).filter(item => item.pieces > 0 || item.price > 0 || item.total > 0);

    const tJelly = jellyCanItems.reduce((s, item) => s + item.total, 0);

    const totalDeductions = formData.expenses.reduce((s, i) => s + (i.txnType !== "payment" ? n(i.amount) : 0), 0);
    const totalIncome     = formData.expenses.reduce((s, i) => s + (i.txnType === "payment"  ? n(i.amount) : 0), 0);
    const totalExp        = totalDeductions - totalIncome; // net effect on expected cash
    const actualCash      = n(formData.actualCash);
    // Every product is expected in cash; for Pipa + Jelly Can, what was actually paid
    const pjTotal         = tPipa + tJelly;
    const pjPay           = formData.pipaJellyPay;
    const pjCash          = pipaJellyCash(pjTotal, pjPay);
    const cashGrandTotal  = t92 + t95 + tPD + n(formData.diesel.cash) + pjCash;

    const payload: ShiftPayload = {
      employee_name: employeeName,
      employee_id: email,
      timestamp: formData.shiftDate ? new Date(formData.shiftDate).toISOString() : new Date().toISOString(),
      fuel_data: {
        fuel_92_liters:        l92,
        fuel_92_price:         p92,
        fuel_92_total:         t92,
        ...(usedNewPump ? { fuel_92_pumps: pumps92 } : {}),
        fuel_95_liters:        l95,
        fuel_95_price:         n(formData.fuel95.price),
        fuel_95_total:         t95,
        premium_diesel_liters: lPD,
        premium_diesel_price:  n(formData.premiumDiesel.price),
        premium_diesel_total:  tPD,
        pipa_amount:           totalPipaContainers,
        pipa_price:            pipaItems.length === 1 ? pipaItems[0].price : 0,
        pipa_total:            tPipa,
        pipa_items:            pipaItems,
        jelly_can_items:       jellyCanItems,
        ...(pjTotal > 0 ? { pipa_jelly_payment: {
          mode: pjPay?.mode ?? "full",
          total: pjTotal,
          cash: pjCash,
          ...(pjPay && pjPay.mode !== "full" && pjPay.note.trim() ? { note: pjPay.note.trim().slice(0, 200) } : {}),
        } } : {}),
        diesel_cash:           n(formData.diesel.cash),
        diesel_price:          n(formData.diesel.price),
      },
      total_expenses:  totalExp,
      expenses_breakdown: formData.expenses
        .map(e => ({ name: e.name.trim(), amount: n(e.amount), ...(e.note?.trim() ? { note: e.note.trim() } : {}) }))
        .filter(e => e.name.length > 0 || e.amount > 0),
      expected_total:  cashGrandTotal - totalExp,
      actual_cash:     actualCash,
      variance:        difference,
    };

    // Push debt transactions for any linked expenses.
    // IMPORTANT: use formData.shiftDate directly (a datetime-local string like
    // "2024-01-15T14:30") so the local date/time is preserved.
    // Never call .toISOString() here — it converts to UTC and shifts the date
    // for users in UTC+ timezones (e.g. Myanmar +6:30).
    const linkedExpensesRaw = formData.expenses.filter(e => (e.profileId || e.createDebtProfile) && n(e.amount) > 0);

    // Local date string "YYYY-MM-DD" — sliced directly, no UTC conversion.
    const localDateStr = formData.shiftDate
      ? formData.shiftDate.slice(0, 10)
      : new Date().toISOString().slice(0, 10);

    // Full local datetime with browser timezone offset appended so Postgres
    // stores the correct UTC instant for timestamptz columns.
    function localISOWithTZ(dtLocal: string): string {
      const off = -new Date().getTimezoneOffset(); // minutes ahead of UTC
      const sign = off >= 0 ? "+" : "-";
      const hh = String(Math.floor(Math.abs(off) / 60)).padStart(2, "0");
      const mm = String(Math.abs(off) % 60).padStart(2, "0");
      // dtLocal is "YYYY-MM-DDTHH:MM" — add seconds + offset
      return `${dtLocal}:00${sign}${hh}:${mm}`;
    }
    const localDateTimeStr = formData.shiftDate
      ? localISOWithTZ(formData.shiftDate)
      : new Date().toISOString();

    const linkedExpenses: LinkedExpensePayload[] = linkedExpensesRaw.map(expense => {
      const d = localDateStr.replace(/-/g, "");
      return {
        ...(expense.profileId ? { profileId: expense.profileId } : { profileName: expense.name }),
        amount: n(expense.amount),
        txnType: expense.txnType === "payment" ? "payment" : "debt",
        ...(expense.note?.trim() ? { note: expense.note.trim() } : {}),
        txnNumber: expense.profileId
          ? `TXN-${d}-${Math.floor(Math.random() * 90000) + 10000}`
          : `TXN-${d}-${crypto.randomUUID()}`,
        localDateTimeStr,
        employeeName,
      };
    });

    let queuedId: string;
    try {
      const item = enqueueShift(payload, linkedExpenses);
      queuedId = item.id;
    } catch {
      // localStorage unavailable (quota exceeded / disabled) — fall back to a
      // direct submit attempt so the shift isn't silently dropped.
      if (linkedExpenses.some(expense => expense.profileName)) {
        confirmingRef.current = false;
        setSubmitting(false);
        setSubmitError(t(lang, "debtQueueUnavailable"));
        return;
      }
      const { error } = await submitShift(payload);
      confirmingRef.current = false;
      setSubmitting(false);
      if (error) { setSubmitError(error.message); return; }
      setLastQueuedId(null);
      setScreen("success");
      return;
    }

    // Data is safely saved locally — advance immediately and sync in the background.
    flushQueue();
    confirmingRef.current = false;
    setSubmitting(false);
    setLastQueuedId(queuedId);
    setScreen("success");
  }

  function handleNewShift() {
    setFormData(EMPTY);
    setGrandTotal(0);
    setDifference(0);
    setLastQueuedId(null);
    setScreen("mode-select");
  }

  return (
    <>
      {screen === "login"       && (
        <LoginScreen
          onSignedIn={handleSignedIn}
          onDenied={mail => { setEmail(mail); setScreen("denied"); }}
          lang={lang} setLang={setLang}
        />
      )}
      {screen === "checking"    && <CheckingScreen lang={lang} />}
      {screen === "denied"      && <DeniedScreen email={email} onBack={() => setScreen("login")} lang={lang} />}
      {screen === "mode-select" && (
        <ModeSelectScreen
          employeeName={employeeName}
          onShift={() => setScreen("form")}
          onChat={() => setScreen("chat")}
          unread={unread}
          onSettings={() => setScreen("settings")}
          onLogout={handleLogout}
          lang={lang} setLang={setLang}
        />
      )}
      {screen === "form"     && (
        <ShiftForm
          employeeName={employeeName}
          onSubmit={handleFormSubmit}
          onLogout={handleLogout}
          onBack={() => setScreen("mode-select")}
          lang={lang} setLang={setLang}
          initialData={formData.shiftDate ? formData : undefined}
        />
      )}
      {screen === "confirm"  && (
        <>
          <ConfirmScreen
            employeeName={employeeName} email={email} form={formData}
            grandTotal={grandTotal} difference={difference}
            onConfirm={handleConfirm} onBack={() => setScreen("form")} submitting={submitting} lang={lang}
          />
          {submitError && (
            <div className="fixed bottom-6 left-1/2 -translate-x-1/2 bg-red-600 text-white text-sm font-semibold rounded-xl px-5 py-3 shadow-xl z-50">
              {submitError}
            </div>
          )}
        </>
      )}
      {screen === "success"  && <SuccessScreen employeeName={employeeName} onNewShift={handleNewShift} queuedItemId={lastQueuedId} lang={lang} />}
      {screen === "settings" && <AppSettingsScreen onBack={() => setScreen("mode-select")} lang={lang} />}
      {screen === "chat" && staff && (
        <div className="h-[100dvh]">
          <TeamChat
            client={authClient}
            me={{ id: staff.id, email: staff.email, role: "staff" }}
            theme="light"
            lang={lang}
            onBack={() => setScreen("mode-select")}
          />
        </div>
      )}

      <SyncStatusBanner isOnline={isOnline} pendingCount={pendingCount} justSynced={justSynced} lang={lang} />
    </>
  );
}
