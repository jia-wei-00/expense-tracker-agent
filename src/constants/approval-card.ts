import type { TCountPhrase, TLocalized } from "@/types/approval-card";

/** The request header that carries the app's UI language. */
export const CARD_LANG_HEADER = "Accept-Language";

/** Longest a step's cards may take to build before they are skipped. */
export const CARD_BUILD_TIMEOUT_MS = 3000;

export const CARD_TITLES = {
  addExpense: { en: "Add records", ms: "Tambah rekod", zh: "添加记录" },
  updateExpense: {
    en: "Update record",
    ms: "Kemas kini rekod",
    zh: "更新记录",
  },
  deleteExpense: { en: "Delete records", ms: "Padam rekod", zh: "删除记录" },
  addRecurring: {
    en: "Add recurring",
    ms: "Tambah berulang",
    zh: "添加定期记录",
  },
  updateRecurring: {
    en: "Update recurring",
    ms: "Kemas kini berulang",
    zh: "更新定期记录",
  },
  setRecurringActive: {
    en: "Pause or resume recurring",
    ms: "Jeda atau sambung berulang",
    zh: "暂停或恢复定期记录",
  },
  deleteRecurring: {
    en: "Delete recurring",
    ms: "Padam berulang",
    zh: "删除定期记录",
  },
  setBudget: { en: "Set budget", ms: "Tetapkan bajet", zh: "设置预算" },
  deleteBudget: { en: "Delete budget", ms: "Padam bajet", zh: "删除预算" },
} satisfies Record<string, TLocalized>;

export const CARD_LABELS = {
  name: { en: "Name", ms: "Nama", zh: "名称" },
  amount: { en: "Amount", ms: "Jumlah", zh: "金额" },
  category: { en: "Category", ms: "Kategori", zh: "类别" },
  type: { en: "Type", ms: "Jenis", zh: "类型" },
  date: { en: "Date", ms: "Tarikh", zh: "日期" },
  dayOfMonth: {
    en: "Day of month",
    ms: "Hari dalam bulan",
    zh: "每月日期",
  },
  status: { en: "Status", ms: "Status", zh: "状态" },
  record: { en: "Record", ms: "Rekod", zh: "记录" },
  recurring: { en: "Recurring", ms: "Berulang", zh: "定期记录" },
  budget: { en: "Budget", ms: "Bajet", zh: "预算" },
  notFound: { en: "Not found", ms: "Tidak dijumpai", zh: "未找到" },
} satisfies Record<string, TLocalized>;

export const CARD_VALUES = {
  expense: { en: "Expense", ms: "Perbelanjaan", zh: "支出" },
  income: { en: "Income", ms: "Pendapatan", zh: "收入" },
  resume: { en: "Resume", ms: "Sambung", zh: "恢复" },
  pause: { en: "Pause", ms: "Jeda", zh: "暂停" },
  yes: { en: "Yes", ms: "Ya", zh: "是" },
  no: { en: "No", ms: "Tidak", zh: "否" },
  overall: { en: "Overall", ms: "Keseluruhan", zh: "总体" },
} satisfies Record<string, TLocalized>;

/** Subtitle phrases; `{n}` stands for the count. */
export const CARD_SUBTITLES = {
  records: {
    one: { en: "{n} record", ms: "{n} rekod", zh: "{n} 条记录" },
    other: { en: "{n} records", ms: "{n} rekod", zh: "{n} 条记录" },
  },
  deleteRecords: {
    one: {
      en: "{n} record · can't be undone",
      ms: "{n} rekod · tidak boleh dibuat asal",
      zh: "{n} 条记录 · 无法撤销",
    },
    other: {
      en: "{n} records · can't be undone",
      ms: "{n} rekod · tidak boleh dibuat asal",
      zh: "{n} 条记录 · 无法撤销",
    },
  },
} satisfies Record<string, TCountPhrase>;

export const CARD_SUBTITLE_TEXTS = {
  monthly: { en: "Monthly", ms: "Bulanan", zh: "每月" },
} satisfies Record<string, TLocalized>;
