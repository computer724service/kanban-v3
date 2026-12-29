// ===== Internationalization (v9) =====
const i18n = {
  fa: {
    appName: 'کانبان',
    addColumn: '+ ستون جدید',
    settings: 'تنظیمات',
    closeSettings: 'بستن تنظیمات',
    closeSearch: 'بستن جستجو',
    close: 'بستن',
    search: 'جستجو',
    boardAria: 'تخته کانبان',
    toggleTheme: 'تغییر حالت روز و شب',
    toggleThemeTitle: 'روز / شب',
    language: 'زبان',
    themeMode: 'حالت نمایش',
    light: 'روز',
    dark: 'شب',
    system: 'خودکار',
    colorTheme: 'تم رنگی',
    themeMono: 'سیاه و سفید',
    themeOcean: 'اقیانوسی',
    themeForest: 'طبیعت',
    themeSunset: 'غروب',
    themeLavender: 'پاستلی',
    themeSlate: 'حرفه‌ای',
    calendar: 'تقویم',
    jalali: 'شمسی',
    gregorian: 'میلادی',
    data: 'داده',
    export: 'خروجی گرفتن (JSON)',
    import: 'وارد کردن',
    reset: 'پاک کردن همه داده‌ها',
    newCard: 'کارت جدید',
    editCard: 'ویرایش کارت',
    title: 'عنوان',
    description: 'توضیحات',
    priority: 'اولویت',
    priorityLow: 'کم',
    priorityMedium: 'متوسط',
    priorityHigh: 'بالا',
    priorityUrgent: 'فوری',
    dueDate: 'تاریخ سررسید',
    dueDateJalali: 'تاریخ سررسید شمسی',
    dueHint: 'فقط عدد بنویسید — اسلش خودکار می‌آید (مثال: ۱۴۰۵۰۷۱۳)',
    dueTime: 'ساعت یادآوری',
    enableRemind: 'فعال کردن هشدار',
    notifSound: 'صدای هشدار',
    defaultNotifSound: 'صدای پیش‌فرض اعلان‌ها',
    previewSound: 'پخش صدا',
    sound1: 'زنگ ملایم ۱',
    sound2: 'زنگ ملایم ۲',
    sound3: 'زنگ کوتاه',
    sound4: 'آلارم نرم',
    sound5: 'نوتیفیکیشن کلاسیک',
    addCustomSound: '+ صدای سفارشی از کامپیوتر',
    notifications: 'اعلان‌ها و هشدار',
    notifStatusUnknown: 'وضعیت مجوز اعلان مشخص نیست',
    notifGranted: 'اعلان سیستم فعال است ✓',
    notifDenied: 'اعلان رد شده — از تنظیمات مرورگر فعال کنید',
    notifDefault: 'هنوز مجوز اعلان داده نشده',
    notifNotSupported: 'این مرورگر از اعلان سیستم پشتیبانی نمی‌کند — صدا و پیام داخل برنامه کار می‌کند',
    testNotifBody: 'این یک اعلان آزمایشی است',
    enableNotif: 'فعال‌سازی اعلان سیستم',
    testNotif: 'تست اعلان + صدا',
    labels: 'برچسب‌ها',
    labelBlue: 'آبی',
    labelGreen: 'سبز',
    labelOrange: 'نارنجی',
    labelRed: 'قرمز',
    labelPurple: 'بنفش',
    checklist: 'چک‌لیست',
    checklistDoneAria: 'انجام شد',
    checklistItemAria: 'متن آیتم چک‌لیست',
    deleteChecklistItem: 'حذف آیتم',
    deleteCard: 'حذف کارت',
    save: 'ذخیره',
    searchPlaceholder: 'جستجو در کارت‌ها...',
    cardTitlePlaceholder: 'عنوان کارت...',
    cardDescPlaceholder: 'توضیحات اختیاری...',
    addCard: '+ افزودن کارت',
    openCard: 'باز کردن کارت',
    columnTitleAria: 'نام ستون',
    deleteColumn: 'حذف ستون',
    stage: 'مرحله',
    emptyBoard: 'هیچ ستونی وجود ندارد',
    emptyBoardHint: 'روی دکمه «+ ستون جدید» کلیک کنید تا شروع کنید.',
    columnDefault: 'ستون جدید',
    toastSaved: 'ذخیره شد',
    toastDeleted: 'حذف شد',
    toastExported: 'فایل خروجی گرفته شد',
    toastImported: 'داده‌ها وارد شدند',
    toastReset: 'همه داده‌ها و تنظیمات پاک شدند',
    toastSoundAdded: 'صدا اضافه شد',
    toastRemind: 'زمان انجام این کار رسیده است',
    toastTitleRequired: 'عنوان کارت را وارد کنید',
    toastDueInvalid: 'تاریخ شمسی نامعتبر است (مثال: ۱۴۰۵/۰۷/۱۳)',
    toastDueRequired: 'برای فعال کردن هشدار، تاریخ سررسید را وارد کنید',
    toastSaveFailed: 'ذخیره‌سازی ناموفق بود — حافظه مرورگر پر است',
    toastExportFailed: 'خروجی گرفتن ناموفق بود',
    toastUpdateReady: 'نسخه جدید آماده است؛ برنامه به‌روزرسانی می‌شود...',
    updateReady: 'نسخه جدید آماده است؛ برنامه به‌روزرسانی می‌شود...',
    importInvalid: 'فایل انتخاب‌شده معتبر نیست یا ساختار آن خراب است. داده‌های فعلی شما دست‌نخورده باقی ماند.',
    customSoundInvalid: 'فقط فایل صوتی معتبر قابل انتخاب است.',
    customSoundTooLarge: 'حجم فایل صدا باید کمتر از ۴۰۰ کیلوبایت باشد.',
    customSoundSaveFailed: 'ذخیره صدا ناموفق بود — حافظه مرورگر پر است.',
    confirmReset: 'آیا مطمئن هستید همه داده‌ها، تنظیمات و صداهای سفارشی پاک شوند؟',
    confirmDeleteCol: 'این ستون و همه کارت‌هایش حذف شوند؟',
    confirmDeleteCard: 'این کارت حذف شود؟',
    due: 'سررسید',
    noDue: 'بدون تاریخ',
    remindOn: 'هشدار فعال',
    versionLabel: 'نسخه ۹',
    col_todo: 'برای انجام',
    col_doing: 'در حال انجام',
    col_done: 'انجام شده'
  },
  en: {
    appName: 'Kanban',
    addColumn: '+ New Column',
    settings: 'Settings',
    closeSettings: 'Close settings',
    closeSearch: 'Close search',
    close: 'Close',
    search: 'Search',
    boardAria: 'Kanban board',
    toggleTheme: 'Toggle day and night mode',
    toggleThemeTitle: 'Day / Night',
    language: 'Language',
    themeMode: 'Display Mode',
    light: 'Day',
    dark: 'Night',
    system: 'System',
    colorTheme: 'Color Theme',
    themeMono: 'Monochrome',
    themeOcean: 'Ocean',
    themeForest: 'Forest',
    themeSunset: 'Sunset',
    themeLavender: 'Lavender',
    themeSlate: 'Slate',
    calendar: 'Calendar',
    jalali: 'Jalali',
    gregorian: 'Gregorian',
    data: 'Data',
    export: 'Export (JSON)',
    import: 'Import',
    reset: 'Reset All Data',
    newCard: 'New Card',
    editCard: 'Edit Card',
    title: 'Title',
    description: 'Description',
    priority: 'Priority',
    priorityLow: 'Low',
    priorityMedium: 'Medium',
    priorityHigh: 'High',
    priorityUrgent: 'Urgent',
    dueDate: 'Due Date',
    dueDateJalali: 'Jalali due date',
    dueHint: 'Digits only — slashes are added automatically (e.g. 14050713)',
    dueTime: 'Reminder Time',
    enableRemind: 'Enable reminder',
    notifSound: 'Notification sound',
    defaultNotifSound: 'Default notification sound',
    previewSound: 'Play sound',
    sound1: 'Soft chime 1',
    sound2: 'Soft chime 2',
    sound3: 'Short ring',
    sound4: 'Gentle alarm',
    sound5: 'Classic notification',
    addCustomSound: '+ Custom sound from computer',
    notifications: 'Notifications & Alerts',
    notifStatusUnknown: 'Notification permission unknown',
    notifGranted: 'System notifications enabled ✓',
    notifDenied: 'Notifications blocked — enable in browser settings',
    notifDefault: 'Notification permission not granted yet',
    notifNotSupported: 'This browser does not support system notifications — in-app sound and alerts still work',
    testNotifBody: 'This is a test notification',
    enableNotif: 'Enable system notifications',
    testNotif: 'Test notification + sound',
    labels: 'Labels',
    labelBlue: 'Blue',
    labelGreen: 'Green',
    labelOrange: 'Orange',
    labelRed: 'Red',
    labelPurple: 'Purple',
    checklist: 'Checklist',
    checklistDoneAria: 'Done',
    checklistItemAria: 'Checklist item text',
    deleteChecklistItem: 'Delete item',
    deleteCard: 'Delete Card',
    save: 'Save',
    searchPlaceholder: 'Search cards...',
    cardTitlePlaceholder: 'Card title...',
    cardDescPlaceholder: 'Optional description...',
    addCard: '+ Add Card',
    openCard: 'Open card',
    columnTitleAria: 'Column name',
    deleteColumn: 'Delete column',
    stage: 'Stage',
    emptyBoard: 'No columns yet',
    emptyBoardHint: 'Click “+ New Column” to get started.',
    columnDefault: 'New Column',
    toastSaved: 'Saved',
    toastDeleted: 'Deleted',
    toastExported: 'Exported successfully',
    toastImported: 'Data imported',
    toastReset: 'All data, settings and custom sounds were cleared',
    toastSoundAdded: 'Sound added',
    toastRemind: 'It is time for this task',
    toastTitleRequired: 'Please enter a card title',
    toastDueInvalid: 'Invalid Jalali date (example: 1405/07/13)',
    toastDueRequired: 'Enter a due date to enable the reminder',
    toastSaveFailed: 'Saving failed — browser storage is full',
    toastExportFailed: 'Export failed',
    toastUpdateReady: 'A new version is ready; reloading...',
    updateReady: 'A new version is ready; reloading...',
    importInvalid: 'The selected file is not a valid Kanban backup. Your current data was not changed.',
    customSoundInvalid: 'Please choose a valid audio file.',
    customSoundTooLarge: 'The sound file must be smaller than 400 KB.',
    customSoundSaveFailed: 'Could not save the sound — browser storage is full.',
    confirmReset: 'Are you sure you want to delete all data, settings and custom sounds?',
    confirmDeleteCol: 'Delete this column and all its cards?',
    confirmDeleteCard: 'Delete this card?',
    due: 'Due',
    noDue: 'No date',
    remindOn: 'Reminder on',
    versionLabel: 'Version 9',
    col_todo: 'To Do',
    col_doing: 'Doing',
    col_done: 'Done'
  }
};

const I18N_LANGS = ['fa', 'en'];

function safeGetLang() {
  try {
    const saved = localStorage.getItem('parsa-lang');
    return I18N_LANGS.includes(saved) ? saved : null;
  } catch (e) {
    return null;
  }
}

let currentLang = safeGetLang() || 'fa';

function t(key) {
  return (i18n[currentLang] && i18n[currentLang][key]) || i18n.en[key] || i18n.fa[key] || key;
}

function applyLanguage(lang) {
  if (!I18N_LANGS.includes(lang)) lang = 'fa';
  currentLang = lang;
  try { localStorage.setItem('parsa-lang', lang); } catch (e) { /* storage may be unavailable */ }
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'fa' ? 'rtl' : 'ltr';

  // Update all elements with data-i18n
  document.querySelectorAll('[data-i18n]').forEach(el => {
    const key = el.getAttribute('data-i18n');
    if (i18n[lang][key] !== undefined) el.textContent = i18n[lang][key];
  });

  // Placeholders
  document.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
    const key = el.getAttribute('data-i18n-placeholder');
    if (i18n[lang][key] !== undefined) el.placeholder = i18n[lang][key];
  });

  // aria-label / title for icon-only controls
  document.querySelectorAll('[data-i18n-aria-label]').forEach(el => {
    const key = el.getAttribute('data-i18n-aria-label');
    if (i18n[lang][key] !== undefined) el.setAttribute('aria-label', i18n[lang][key]);
  });
  document.querySelectorAll('[data-i18n-title]').forEach(el => {
    const key = el.getAttribute('data-i18n-title');
    if (i18n[lang][key] !== undefined) el.setAttribute('title', i18n[lang][key]);
  });

  // Update select options (textContent so option labels stay plain text)
  const prioritySelect = document.getElementById('card-priority');
  if (prioritySelect && prioritySelect.options.length >= 4) {
    prioritySelect.options[0].textContent = i18n[lang].priorityLow;
    prioritySelect.options[1].textContent = i18n[lang].priorityMedium;
    prioritySelect.options[2].textContent = i18n[lang].priorityHigh;
    prioritySelect.options[3].textContent = i18n[lang].priorityUrgent;
  }

  // Language buttons
  document.querySelectorAll('.lang-btn').forEach(btn => {
    const active = btn.dataset.lang === lang;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
}
