const { contextBridge, ipcRenderer } = require('electron');

// ========== SECURITY: Input Validation ==========

// Whitelist of allowed setting keys
const ALLOWED_SETTINGS = [
  'fontSize',
  'startAtLogin',
  'hideToTray',
  'focusMode',
  'showIconBar',
  'notificationSound',
  'notificationPreview',
  'badgeShowCount',
  'spellCheckLanguages'
];

// Validate setting key
function isValidSettingKey(key) {
  return typeof key === 'string' && ALLOWED_SETTINGS.includes(key);
}

// Validate setting value based on key
function isValidSettingValue(key, value) {
  switch (key) {
    case 'fontSize':
      return typeof value === 'number' && value >= 50 && value <= 200;
    case 'startAtLogin':
    case 'hideToTray':
    case 'focusMode':
    case 'showIconBar':
    case 'notificationSound':
    case 'notificationPreview':
    case 'badgeShowCount':
      return typeof value === 'boolean';
    case 'spellCheckLanguages':
      return Array.isArray(value) &&
             value.length <= 5 &&
             value.every(lang => typeof lang === 'string' && /^[a-z]{2}(-[A-Z]{2})?$/.test(lang));
    default:
      return false;
  }
}

// ========== Exposed API ==========

contextBridge.exposeInMainWorld('messengerApp', {
  // Version info
  getVersion: () => ipcRenderer.invoke('get-version'),

  // Settings - with validation
  getSettings: () => ipcRenderer.invoke('get-settings'),

  setSetting: (key, value) => {
    // Validate inputs before sending
    if (!isValidSettingKey(key)) {
      console.error('Invalid setting key:', key);
      return;
    }
    if (!isValidSettingValue(key, value)) {
      console.error('Invalid setting value for', key);
      return;
    }
    ipcRenderer.send('setting-changed', { key, value });
  },

  getSpellCheckLanguages: () => ipcRenderer.invoke('get-spell-check-languages'),

  // Navigation - no parameters needed, safe
  openShortcuts: () => ipcRenderer.send('open-shortcuts'),
  openMessengerSettings: () => ipcRenderer.send('open-messenger-settings'),

  // Events from main process - validate callback is function
  onSettingUpdated: (callback) => {
    if (typeof callback !== 'function') {
      console.error('Callback must be a function');
      return;
    }
    ipcRenderer.on('setting-updated', (_, data) => callback(data));
  }
});
