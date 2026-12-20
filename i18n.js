// ===== Internationalization =====
const i18n = {
  fa: {
    appName: 'کانبان پارسا',
    addColumn: '+ ستون جدید',
    settings: 'تنظیمات',
    language: 'زبان',
    themeMode: 'حالت نمایش',
    light: 'روز',
    dark: 'شب',
    system: 'خودکار',
    colorTheme: 'تم رنگی',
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
    labels: 'برچسب‌ها',
    checklist: 'چک‌لیست',
    deleteCard: 'حذف کارت',
    save: 'ذخیره',
    searchPlaceholder: 'جستجو در کارت‌ها...',
    cardTitlePlaceholder: 'عنوان کارت...',
    cardDescPlaceholder: 'توضیحات اختیاری...',
    addCard: '+ افزودن کارت',
    emptyBoard: 'هیچ ستونی وجود ندارد',
    emptyBoardHint: 'روی دکمه «+ ستون جدید» کلیک کنید تا شروع کنید.',
    columnDefault: 'ستون جدید',
    toastSaved: 'ذخیره شد',
    toastDeleted: 'حذف شد',
    toastExported: 'فایل خروجی گرفته شد',
    toastImported: 'داده‌ها وارد شدند',
    toastReset: 'همه داده‌ها پاک شدند',
    confirmReset: 'آیا مطمئن هستید همه داده‌ها پاک شوند؟',
    confirmDeleteCol: 'این ستون و همه کارت‌هایش حذف شوند؟',
    due: 'سررسید',
    noDue: 'بدون تاریخ'
  },
  en: {
    appName: 'Kanban Parsa',
    addColumn: '+ New Column',
    settings: 'Settings',
    language: 'Language',
    themeMode: 'Display Mode',
    light: 'Light',
    dark: 'Dark',
    system: 'System',
    colorTheme: 'Color Theme',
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
    labels: 'Labels',
    checklist: 'Checklist',
    deleteCard: 'Delete Card',
    save: 'Save',
    searchPlaceholder: 'Search cards...',
    cardTitlePlaceholder: 'Card title...',
    cardDescPlaceholder: 'Optional description...',
    addCard: '+ Add Card',
    emptyBoard: 'No columns yet',
    emptyBoardHint: 'Click “+ New Column” to get started.',
    columnDefault: 'New Column',
    toastSaved: 'Saved',
    toastDeleted: 'Deleted',
    toastExported: 'Exported successfully',
    toastImported: 'Data imported',
    toastReset: 'All data cleared',
    confirmReset: 'Are you sure you want to reset all data?',
    confirmDeleteCol: 'Delete this column and all its cards?',
    due: 'Due',
    noDue: 'No date'
  }
};

let currentLang = localStorage.getItem('parsa-lang') || 'fa';

function t(key) {
  return i18n[currentLang][key] || i18n.en[key] || key;
}

function applyLanguage(lang) {
  currentLang = lang;
  localStorage.setItem('parsa-lang', lang);
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'fa' ? 'rtl' : 'ltr';

  // Update all elements with data-i18n
  document.querySelectorAll('[data-i18n]').forEach(el => {
    const key = el.getAttribute('data-i18n');
    if (i18n[lang][key]) el.textContent = i18n[lang][key];
  });

  // Placeholders
  document.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
    const key = el.getAttribute('data-i18n-placeholder');
    if (i18n[lang][key]) el.placeholder = i18n[lang][key];
  });

  // Update select options
  const prioritySelect = document.getElementById('card-priority');
  if (prioritySelect) {
    prioritySelect.options[0].text = t('priorityLow');
    prioritySelect.options[1].text = t('priorityMedium');
    prioritySelect.options[2].text = t('priorityHigh');
    prioritySelect.options[3].text = t('priorityUrgent');
  }

  // Language buttons
  document.querySelectorAll('.lang-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.lang === lang);
  });
}
