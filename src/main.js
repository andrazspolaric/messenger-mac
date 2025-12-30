const { app, BrowserWindow, Menu, shell, Tray, nativeImage, session, globalShortcut, ipcMain, Notification, systemPreferences, MenuItem } = require('electron');
const path = require('path');
const fs = require('fs');

// Read package.json for version info
const packageJson = require('../package.json');
const appVersion = `${packageJson.version} (${packageJson.buildNumber})`;

// ========== MEMORY OPTIMIZATIONS ==========

// Limit V8 heap size (default is ~1.4GB, limit to 256MB for main process)
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=256');

// Enable V8 code caching for faster startup
app.commandLine.appendSwitch('v8-cache-options', 'code');

// Disable GPU shader disk cache (saves memory)
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');

// Limit renderer process memory
app.commandLine.appendSwitch('renderer-process-limit', '1');

// Disable background timer throttling (we handle it ourselves)
app.commandLine.appendSwitch('disable-background-timer-throttling', 'false');

// Enable aggressive memory release
app.commandLine.appendSwitch('memory-pressure-off');

// ========== SECURITY HARDENING ==========

// Allowed domains for navigation
const ALLOWED_DOMAINS = [
  'messenger.com',
  'www.messenger.com',
  'facebook.com',
  'www.facebook.com',
  'fbcdn.net',
  'fbsbx.com',
  'facebook.net'
];

// Check if URL is allowed
function isAllowedUrl(url) {
  try {
    const parsed = new URL(url);
    return ALLOWED_DOMAINS.some(domain =>
      parsed.hostname === domain || parsed.hostname.endsWith('.' + domain)
    );
  } catch {
    return false;
  }
}

// Disable dangerous Electron features
app.on('web-contents-created', (event, contents) => {
  // Disable navigation to non-allowed URLs
  contents.on('will-navigate', (event, navigationUrl) => {
    if (!isAllowedUrl(navigationUrl)) {
      event.preventDefault();
      shell.openExternal(navigationUrl);
    }
  });

  // Prevent new windows to non-allowed URLs
  contents.setWindowOpenHandler(({ url }) => {
    if (!isAllowedUrl(url) && url !== 'about:blank') {
      shell.openExternal(url);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });

  // Disable webview creation (security risk)
  contents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });
});

// Reject invalid SSL certificates
app.on('certificate-error', (event, webContents, url, error, certificate, callback) => {
  // Always reject invalid certificates
  event.preventDefault();
  callback(false);
});

// ========== END SECURITY HARDENING ==========

// Settings with new defaults
const settingsPath = path.join(app.getPath('userData'), 'settings.json');
let settings = {
  width: 1200,
  height: 800,
  fontSize: 100,
  startAtLogin: false,
  hideToTray: true,
  focusMode: false,
  showIconBar: false,
  // Notification settings
  notificationSound: true,
  notificationPreview: true,
  badgeShowCount: true,
  // Spell check settings
  spellCheckLanguages: ['en-US'],
};
try { settings = { ...settings, ...JSON.parse(fs.readFileSync(settingsPath, 'utf8')) }; } catch {}
const saveSettings = () => fs.writeFileSync(settingsPath, JSON.stringify(settings));

let mainWindow, settingsWindow, shortcutsWindow, tray, unreadCount = 0;
let badgeClearTimer = null;

// Consolidated page scripts - notifications, call detection, calendar, message handling
function setupPageScripts() {
  mainWindow.webContents.executeJavaScript(`
    (function() {
      // === NOTIFICATION OVERRIDE ===
      var OriginalNotification = window.Notification;
      window.Notification = function(title, options) {
        window.postMessage({
          type: 'show-notification',
          title: title,
          body: options?.body || '',
          icon: options?.icon || '',
          tag: options?.tag || ''
        }, '*');
        return new OriginalNotification(title, options);
      };
      window.Notification.permission = OriginalNotification.permission;
      window.Notification.requestPermission = OriginalNotification.requestPermission.bind(OriginalNotification);

      // === CALL DETECTION WITH DEBOUNCING ===
      var callNotified = false;
      var debounceTimer = null;
      var callIndicators = [
        '[data-testid="incoming_call"]',
        '[aria-label*="incoming call"]',
        '[aria-label*="Incoming call"]',
        '[aria-label*="calling you"]',
        '[role="dialog"][aria-label*="call"]',
        'div[class*="incomingCall"]',
        'div[class*="CallScreen"]'
      ];

      function checkForCalls() {
        var hasIncomingCall = false;
        for (var i = 0; i < callIndicators.length; i++) {
          if (document.querySelector(callIndicators[i])) {
            hasIncomingCall = true;
            break;
          }
        }
        if (!hasIncomingCall) {
          var videos = document.querySelectorAll('video');
          for (var i = 0; i < videos.length; i++) {
            if (!videos[i].paused && videos[i].readyState >= 2) {
              hasIncomingCall = true;
              break;
            }
          }
        }
        if (!hasIncomingCall && (document.title.toLowerCase().includes('calling') ||
            document.title.toLowerCase().includes('ringing'))) {
          hasIncomingCall = true;
        }
        if (hasIncomingCall && !callNotified) {
          callNotified = true;
          window.postMessage({ type: 'incoming-call' }, '*');
          setTimeout(function() { callNotified = false; }, 30000);
        } else if (!hasIncomingCall && callNotified) {
          setTimeout(function() {
            var stillHasCall = callIndicators.some(function(sel) {
              return document.querySelector(sel);
            });
            if (!stillHasCall) callNotified = false;
          }, 2000);
        }
      }

      var observer = new MutationObserver(function() {
        // Debounce: only check every 100ms max
        if (debounceTimer) return;
        debounceTimer = setTimeout(function() {
          debounceTimer = null;
          checkForCalls();
        }, 100);
      });
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['class', 'aria-label', 'data-testid']
      });

      document.addEventListener('play', function(e) {
        if (e.target.tagName === 'AUDIO') {
          window.postMessage({ type: 'incoming-call' }, '*');
        }
      }, true);

      // === CALENDAR LINK DETECTION ===
      document.addEventListener('click', function(e) {
        var link = e.target.closest('a[href]');
        if (link) {
          var href = link.getAttribute('href');
          if (href && (
            href.includes('calendar.google.com') ||
            href.includes('outlook.live.com/calendar') ||
            href.includes('outlook.office.com/calendar') ||
            href.match(/\\.ics(\\?|$)/) ||
            href.includes('webcal://')
          )) {
            e.preventDefault();
            e.stopPropagation();
            window.postMessage({ type: 'open-calendar-link', url: href }, '*');
          }
        }

        // === CALL BUTTON DETECTION ===
        var callButton = e.target.closest('[aria-label*="call" i], [aria-label*="Call" i], [data-testid*="call" i]');
        if (callButton) {
          window.postMessage({ type: 'start-call' }, '*');
        }
      }, true);

      // === MESSAGE HANDLER FOR MAIN PROCESS COMMUNICATION ===
      window.addEventListener('message', function(event) {
        if (!event.data || !event.data.type) return;
        if (event.data.type === 'incoming-call' || event.data.type === 'start-call') {
          document.title = '[CALL] ' + document.title.replace('[CALL] ', '');
          setTimeout(function() {
            document.title = document.title.replace('[CALL] ', '');
          }, 100);
        } else if (event.data.type === 'show-notification') {
          document.title = '[NOTIFY:' + btoa(JSON.stringify({
            title: event.data.title,
            body: event.data.body
          })) + '] ' + document.title.replace(/\\[NOTIFY:[^\\]]+\\] /, '');
          setTimeout(function() {
            document.title = document.title.replace(/\\[NOTIFY:[^\\]]+\\] /, '');
          }, 100);
        }
      });
    })();
  `).catch(() => {});

  // Listen for console messages about calls
  mainWindow.webContents.on('console-message', (event, level, message) => {
    if (message.toLowerCase().includes('incoming') && message.toLowerCase().includes('call')) {
      handleIncomingCall();
    }
  });
}

// Show native notification with user settings
function showNativeNotification(title, body, icon) {
  if (!Notification.isSupported()) return;

  const notification = new Notification({
    title: settings.notificationPreview ? title : 'Messenger',
    body: settings.notificationPreview ? body : 'New message',
    silent: !settings.notificationSound,
    icon: icon || undefined,
  });

  notification.on('click', () => {
    mainWindow.show();
    mainWindow.focus();
  });

  notification.show();
}

// Request notification permission on startup
function requestNotificationPermission() {
  // Electron handles this automatically, but we trigger a test notification
  // to prompt the user for permission on macOS
  if (Notification.isSupported()) {
    // The permission dialog will show when first notification is created
    // We don't need to do anything special here
  }
}

// Track if we've already requested call permissions
let callPermissionsRequested = false;

// Track last call notification time to prevent spam
let lastCallNotificationTime = 0;

// Request camera and microphone permissions on first call
async function requestCallPermissions() {
  if (process.platform !== 'darwin' || callPermissionsRequested) return;
  callPermissionsRequested = true;

  try {
    // Check and request microphone permission
    const micStatus = systemPreferences.getMediaAccessStatus('microphone');
    if (micStatus === 'not-determined') {
      try {
        await systemPreferences.askForMediaAccess('microphone');
      } catch (e) {
        // Ignore errors in dev mode (unsigned app)
      }
    }

    // Check and request camera permission
    const camStatus = systemPreferences.getMediaAccessStatus('camera');
    if (camStatus === 'not-determined') {
      try {
        await systemPreferences.askForMediaAccess('camera');
      } catch (e) {
        // Ignore errors in dev mode (unsigned app)
      }
    }
  } catch (err) {
    // Ignore errors - permissions will be requested when needed
  }
}

function createWindow() {
  // Use Chrome user agent to make Messenger think it's a real browser
  const chromeVersion = process.versions.chrome;
  const userAgent = `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVersion} Safari/537.36`;

  mainWindow = new BrowserWindow({
    width: settings.width,
    height: settings.height,
    x: settings.x,
    y: settings.y,
    titleBarStyle: 'default',
    // Memory optimization: enable background throttling by default
    backgroundThrottling: true,
    backgroundColor: '#1a1a1c',
    webPreferences: {
      spellcheck: true,
      // Enable features needed for WebRTC calls
      webSecurity: true,
      allowRunningInsecureContent: false,
      // Required for media capture
      sandbox: false,
      // CRITICAL: This fixes video/audio calls - enables proper window.open() handling
      nativeWindowOpen: true,
      // Memory optimizations
      backgroundThrottling: true,
      enableBlinkFeatures: '',
      // Disable features we don't need
      webgl: true, // Keep for video calls
      images: true,
    },
    show: false, // Don't show until ready
  });

  // Set user agent to Chrome
  mainWindow.webContents.setUserAgent(userAgent);

  mainWindow.loadURL('https://www.messenger.com/');
  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  // Set up spell checker with user's preferred languages
  session.defaultSession.setSpellCheckerLanguages(settings.spellCheckLanguages);

  // Add context menu with spell check suggestions
  mainWindow.webContents.on('context-menu', (event, params) => {
    const menu = new Menu();

    // Add spell check suggestions
    if (params.misspelledWord) {
      for (const suggestion of params.dictionarySuggestions) {
        menu.append(new MenuItem({
          label: suggestion,
          click: () => mainWindow.webContents.replaceMisspelling(suggestion)
        }));
      }
      if (params.dictionarySuggestions.length > 0) {
        menu.append(new MenuItem({ type: 'separator' }));
      }
      menu.append(new MenuItem({
        label: 'Add to Dictionary',
        click: () => mainWindow.webContents.session.addWordToSpellCheckerDictionary(params.misspelledWord)
      }));
      menu.append(new MenuItem({ type: 'separator' }));
    }

    // Standard edit menu items
    if (params.isEditable) {
      menu.append(new MenuItem({ label: 'Cut', role: 'cut', enabled: params.editFlags.canCut }));
      menu.append(new MenuItem({ label: 'Copy', role: 'copy', enabled: params.editFlags.canCopy }));
      menu.append(new MenuItem({ label: 'Paste', role: 'paste', enabled: params.editFlags.canPaste }));
      menu.append(new MenuItem({ label: 'Select All', role: 'selectAll' }));
    } else if (params.selectionText) {
      menu.append(new MenuItem({ label: 'Copy', role: 'copy' }));
    }

    // Only show menu if we have items
    if (menu.items.length > 0) {
      menu.popup();
    }
  });

  // Grant permissions for notifications, media (camera/mic), and screen sharing
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    const allowedPermissions = ['notifications', 'media', 'mediaKeySystem', 'pointerLock', 'fullscreen'];
    if (allowedPermissions.includes(permission)) {
      callback(true);
    } else {
      callback(false);
    }
  });

  // Auto-grant permission checks
  session.defaultSession.setPermissionCheckHandler((webContents, permission) => {
    const allowedPermissions = ['notifications', 'media', 'mediaKeySystem'];
    return allowedPermissions.includes(permission);
  });

  mainWindow.webContents.once('did-finish-load', () => {
    initializePageStyles();
  });

  // Re-apply styles on navigation
  mainWindow.webContents.on('did-finish-load', () => {
    initializePageStyles();
  });

  // Hide to tray instead of closing
  mainWindow.on('close', (e) => {
    if (settings.hideToTray && !app.isQuitting) {
      e.preventDefault();
      mainWindow.hide();
      return;
    }
    const b = mainWindow.getBounds();
    settings = { ...settings, ...b };
    saveSettings();
  });

  // Memory optimization: throttle when hidden
  mainWindow.on('hide', () => {
    // Reduce background activity when hidden
    mainWindow.webContents.setBackgroundThrottling(true);
  });

  mainWindow.on('show', () => {
    // Resume normal activity when shown
    mainWindow.webContents.setBackgroundThrottling(false);
  });

  // Memory optimization: release memory when minimized
  mainWindow.on('minimize', () => {
    // Trigger garbage collection hint
    if (global.gc) {
      global.gc();
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    // Allow call windows to open properly
    if (url.includes('messenger.com') || url.includes('facebook.com') || url === 'about:blank') {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          webPreferences: {
            nativeWindowOpen: true,
            sandbox: false,
          }
        }
      };
    }
    // Open external links in default browser
    shell.openExternal(url);
    return { action: 'deny' };
  });

  // Handle new windows (call windows) - set proper user agent
  mainWindow.webContents.on('did-create-window', (childWindow) => {
    childWindow.webContents.setUserAgent(userAgent);
  });

  // Track unread count from page title and detect calls/notifications
  mainWindow.webContents.on('page-title-updated', (_, title) => {
    // Check for incoming call indicator
    if (title.includes('[CALL]') || title.toLowerCase().includes('calling') || title.toLowerCase().includes('ringing')) {
      handleIncomingCall();
    }

    // Check for notification indicator
    const notifyMatch = title.match(/\[NOTIFY:([^\]]+)\]/);
    if (notifyMatch) {
      try {
        const data = JSON.parse(atob(notifyMatch[1]));
        showNativeNotification(data.title, data.body);
      } catch {}
    }

    const m = title.match(/\((\d+)\)/);
    const newCount = m ? parseInt(m[1]) : 0;

    // Cancel any pending clear if we have a count (even if same as current)
    if (newCount > 0 && badgeClearTimer) {
      clearTimeout(badgeClearTimer);
      badgeClearTimer = null;
    }

    // Only update badge if count actually changed
    if (newCount !== unreadCount) {
      if (newCount > 0) {
        // New messages: update immediately
        unreadCount = newCount;
        // Show count or just a dot based on setting
        app.dock?.setBadge(settings.badgeShowCount ? String(unreadCount) : '•');
        updateTrayTitle();
      } else {
        // Count dropped to 0: wait before clearing (Messenger title flickers)
        if (!badgeClearTimer) {
          badgeClearTimer = setTimeout(() => {
            badgeClearTimer = null;
            unreadCount = 0;
            app.dock?.setBadge('');
            updateTrayTitle();
          }, 2000);
        }
      }
    }
  });

  // Handle calendar links - open in default calendar app
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url.includes('calendar.google.com/calendar/render') ||
        url.includes('outlook.live.com/calendar') ||
        url.includes('outlook.office.com/calendar') ||
        url.match(/\.ics(\?|$)/) ||
        url.startsWith('webcal://')) {
      event.preventDefault();
      // Convert webcal:// to https:// for .ics files
      const calUrl = url.replace('webcal://', 'https://');
      shell.openExternal(calUrl);
    }
  });
}

function initializePageStyles() {
  // Combined CSS for traffic lights and main container spacing
  mainWindow.webContents.insertCSS(`
    body::before {
      content: '';
      position: fixed;
      top: 0; left: 0; right: 0;
      height: 52px;
      -webkit-app-region: drag;
      z-index: 99999;
      pointer-events: none;
    }
    input,textarea,button,a,[role="button"] { -webkit-app-region: no-drag; }
    body > div:first-child {
      margin-top: 20px !important;
      height: calc(100vh - 20px) !important;
      max-height: calc(100vh - 20px) !important;
    }
  `);

  // Apply font size (zoom)
  if (settings.fontSize !== 100) {
    applyFontSize();
  }

  // Apply focus mode if enabled
  if (settings.focusMode) {
    applyFocusMode(true);
  }

  // Apply icon bar visibility (hidden by default unless showIconBar is true)
  // Delay to ensure page is fully loaded
  setTimeout(() => {
    applyHideIconBar(!settings.showIconBar);
  }, 2000);

  // Setup all page scripts (notifications, call detection, calendar)
  setupPageScripts();
}

function updateTrayTitle() {
  if (tray) {
    tray.setTitle(unreadCount > 0 ? String(unreadCount) : '');
    tray.setToolTip(unreadCount > 0 ? `Messenger (${unreadCount} unread)` : 'Messenger');
  }
}

function applyFontSize() {
  // Use Electron's zoom factor instead of CSS
  const zoomFactor = settings.fontSize / 100;
  mainWindow.webContents.setZoomFactor(zoomFactor);
}

// Focus mode - hide conversation list sidebar
function applyFocusMode(enable) {
  mainWindow.webContents.executeJavaScript(`
    (function() {
      var styleId = 'messenger-focus-mode';
      var existing = document.getElementById(styleId);

      if (${enable}) {
        if (!existing) {
          var style = document.createElement('style');
          style.id = styleId;
          style.textContent = \`
            [role="navigation"] { display: none !important; }
            [role="main"] {
              margin-left: 0 !important;
              width: 100% !important;
              max-width: 100% !important;
            }
          \`;
          document.head.appendChild(style);
        }
      } else {
        if (existing) {
          existing.remove();
        }
      }
    })();
  `).catch(() => {});
}

// Hide left icon bar (Chats, Marketplace, etc)
function applyHideIconBar(enable) {
  mainWindow.webContents.executeJavaScript(`
    (function() {
      var styleId = 'messenger-hide-icon-bar-style';
      var existing = document.getElementById(styleId);
      if (existing) existing.remove();

      // Remove old event listeners by replacing element
      var oldTrigger = document.getElementById('icon-bar-trigger');
      if (oldTrigger) oldTrigger.remove();

      if (${enable}) {
        var style = document.createElement('style');
        style.id = styleId;
        style.textContent = \`
          /* Remove left gap when icon bar is hidden */
          [role="navigation"] {
            padding-left: 0 !important;
            margin-left: 0 !important;
            gap: 0 !important;
          }
          [role="navigation"] > div {
            padding-left: 0 !important;
            margin-left: 0 !important;
            gap: 0 !important;
            transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1) !important;
          }
          body > div, #root, [data-pagelet] {
            padding-left: 0 !important;
            margin-left: 0 !important;
          }
          /* Smooth transition for chat list when sidebar animates */
          [role="navigation"] > div:not([data-icon-bar]) {
            transition: margin-left 0.3s cubic-bezier(0.4, 0, 0.2, 1),
                        padding-left 0.3s cubic-bezier(0.4, 0, 0.2, 1),
                        width 0.3s cubic-bezier(0.4, 0, 0.2, 1) !important;
          }

          /* Icon bar - smooth slide animation */
          [data-icon-bar] {
            overflow: hidden !important;
            transition: transform 0.3s cubic-bezier(0.4, 0, 0.2, 1),
                        opacity 0.25s cubic-bezier(0.4, 0, 0.2, 1),
                        width 0.3s cubic-bezier(0.4, 0, 0.2, 1);
            will-change: transform, opacity, width;
            transform-origin: left center;
          }
          [data-icon-bar="hidden"] {
            width: 0 !important;
            min-width: 0 !important;
            opacity: 0 !important;
            pointer-events: none !important;
            transform: translateX(-10px) !important;
          }
          [data-icon-bar="visible"] {
            width: auto !important;
            min-width: 65px !important;
            max-width: 250px !important;
            padding-right: 15px !important;
            opacity: 1 !important;
            pointer-events: auto !important;
            overflow: visible !important;
            transform: translateX(0) !important;
          }
          [data-icon-bar="expanded"] {
            width: auto !important;
            min-width: 250px !important;
            max-width: none !important;
            padding-right: 15px !important;
            opacity: 1 !important;
            pointer-events: auto !important;
            overflow: visible !important;
            transform: translateX(0) !important;
          }
                  \`;
        document.head.appendChild(style);

        // Find the icon bar - look for narrow element with SVG icons
        var iconBar = null;
        var nav = document.querySelector('[role="navigation"]');

        if (nav) {
          // Get direct children of navigation
          var children = nav.children;
          for (var i = 0; i < children.length; i++) {
            var child = children[i];
            var rect = child.getBoundingClientRect();
            var svgCount = child.querySelectorAll('svg').length;
            // Look for narrow element (30-100px wide) with SVGs
            if (rect.width > 30 && rect.width < 100 && svgCount >= 2) {
              iconBar = child;
              break;
            }
          }
        }

        if (iconBar) {
          // Measure actual width before hiding
          var actualWidth = iconBar.getBoundingClientRect().width;

          // Update CSS with actual min-width + 5px extra
          var widthStyle = document.createElement('style');
          widthStyle.textContent = '[data-icon-bar="visible"] { min-width: ' + (actualWidth + 5) + 'px !important; }';
          document.head.appendChild(widthStyle);

          iconBar.setAttribute('data-icon-bar', 'hidden');
          var isVisible = false;
          var isHovering = false;
          var showTimer = null;
          var hideTimer = null;

          function showBar() {
            clearTimeout(hideTimer);
            if (!isVisible) {
              iconBar.setAttribute('data-icon-bar', 'visible');
              isVisible = true;
            }
          }

          function hideBar() {
            clearTimeout(hideTimer);
            if (!isHovering) {
              clearTimeout(showTimer);
              hideTimer = setTimeout(function() {
                if (!isHovering) {
                  iconBar.setAttribute('data-icon-bar', 'hidden');
                  isVisible = false;
                }
              }, 150);
            }
          }

          // Track mouse position and velocity for smart triggering
          var lastMouseX = 0;
          var lastMouseTime = 0;
          var mouseInTriggerZone = false;

          // Show when mouse is at left edge with intent detection
          document.addEventListener('mousemove', function(e) {
            var now = Date.now();
            var deltaTime = now - lastMouseTime;
            var deltaX = Math.abs(e.clientX - lastMouseX);
            var velocity = deltaTime > 0 ? deltaX / deltaTime : 0;

            lastMouseX = e.clientX;
            lastMouseTime = now;

            if (e.clientX < 30) {
              mouseInTriggerZone = true;
              // Only start timer if mouse is moving slowly (not passing through)
              if (!isVisible && !showTimer && velocity < 0.5) {
                showTimer = setTimeout(function() {
                  // Double-check mouse is still in trigger zone when timer fires
                  if (mouseInTriggerZone && !isVisible) {
                    showBar();
                  }
                  showTimer = null;
                }, 250);
              }
            } else {
              mouseInTriggerZone = false;
              clearTimeout(showTimer);
              showTimer = null;
              if (isVisible && !isHovering && e.clientX > 100) {
                hideBar();
              }
            }
          });

          // Cancel timer when mouse leaves the window
          document.addEventListener('mouseleave', function() {
            mouseInTriggerZone = false;
            clearTimeout(showTimer);
            showTimer = null;
          });

          // Track hovering over icon bar
          iconBar.addEventListener('mouseenter', function() {
            isHovering = true;
          });

          iconBar.addEventListener('mouseleave', function() {
            isHovering = false;
            hideBar();
          });

          // Track if user manually expanded the sidebar
          var userExpanded = false;

          // Detect when sidebar expands (user clicks expand button)
          var resizeObserver = new ResizeObserver(function(entries) {
            for (var entry of entries) {
              var width = entry.contentRect.width;
              var currentState = iconBar.getAttribute('data-icon-bar');
              // Only mark as expanded if width is significantly larger (user clicked expand)
              if (width > 300 && currentState === 'visible') {
                iconBar.setAttribute('data-icon-bar', 'expanded');
                userExpanded = true;
              } else if (width <= 100 && userExpanded) {
                // User collapsed the sidebar
                userExpanded = false;
                iconBar.setAttribute('data-icon-bar', 'visible');
              }
            }
          });
          resizeObserver.observe(iconBar);
        }
      } else {
        // Restore
        var hidden = document.querySelector('[data-icon-bar]');
        if (hidden) {
          hidden.removeAttribute('data-icon-bar');
          hidden.style.cssText = '';
        }
      }
    })();
  `).catch(() => {});
}

// Handle incoming call - show window, bounce dock, notify
async function handleIncomingCall() {
  const now = Date.now();

  // Cooldown: only notify once every 30 seconds to prevent spam
  if (now - lastCallNotificationTime < 30000) {
    return;
  }
  lastCallNotificationTime = now;

  // Request camera/mic permissions on first call
  await requestCallPermissions();

  // Show and focus the window
  if (!mainWindow.isVisible()) {
    mainWindow.show();
  }
  mainWindow.focus();

  // Bounce dock icon (macOS)
  if (process.platform === 'darwin') {
    app.dock?.bounce('critical');
  }

  // Flash window frame (Windows)
  mainWindow.flashFrame(true);
  setTimeout(() => mainWindow.flashFrame(false), 3000);

  // Show native notification
  if (Notification.isSupported()) {
    const notification = new Notification({
      title: 'Messenger',
      body: 'Incoming call...',
      silent: false,
      urgency: 'critical'
    });
    notification.on('click', () => {
      mainWindow.show();
      mainWindow.focus();
    });
    notification.show();
  }
}

function selectChat(index) {
  mainWindow.webContents.executeJavaScript(`
    (function() {
      var conversations = [];
      var allLinks = document.querySelectorAll('a[href*="/t/"]');
      var seen = {};
      allLinks.forEach(function(link) {
        var href = link.getAttribute('href');
        if (!href || seen[href]) return;
        if (!href.match(/\\/t\\/[0-9a-zA-Z]+/)) return;
        var rect = link.getBoundingClientRect();
        if (rect.width > 50 && rect.height > 30 && rect.left < 400 && rect.top > 0) {
          seen[href] = true;
          conversations.push({ link: link, top: rect.top });
        }
      });
      conversations.sort(function(a, b) { return a.top - b.top; });
      if (conversations[${index}]) {
        conversations[${index}].link.click();
        return true;
      }
      return false;
    })();
  `).catch(() => {});
}

// Cmd+K: Quick switcher - focus search
function focusSearch() {
  mainWindow.webContents.executeJavaScript(`
    (function() {
      var search = document.querySelector('input[placeholder*="Search"], input[aria-label*="Search"]');
      if (search) {
        search.focus();
        search.select();
        return true;
      }
      return false;
    })();
  `).catch(() => {});
}

// Cmd+N: New message
function newMessage() {
  mainWindow.webContents.executeJavaScript(`
    (function() {
      // Look for new message button (pencil/compose icon)
      var btn = document.querySelector('[aria-label*="New message"], [aria-label*="new message"], [aria-label*="Compose"]');
      if (btn) {
        btn.click();
        return true;
      }
      // Fallback: look for SVG compose button
      var svgBtns = document.querySelectorAll('svg');
      for (var i = 0; i < svgBtns.length; i++) {
        var parent = svgBtns[i].closest('[role="button"]');
        if (parent && parent.getBoundingClientRect().top < 100) {
          parent.click();
          return true;
        }
      }
      return false;
    })();
  `).catch(() => {});
}

// Cmd+F: Find in conversation - use browser's native find
function findInConversation() {
  mainWindow.webContents.executeJavaScript(`
    (function() {
      // First, try to click on the conversation header area to open details
      var header = document.querySelector('[data-scope="messages_table"] [role="button"]');
      if (header) {
        header.click();
        // Then look for search option after a delay
        setTimeout(function() {
          var searchOption = document.querySelector('[aria-label*="Search"], [role="menuitem"]');
          if (searchOption && searchOption.textContent.toLowerCase().includes('search')) {
            searchOption.click();
          }
        }, 300);
        return true;
      }
      return false;
    })();
  `).catch(() => {});
  // Fallback: use Electron's built-in find
  setTimeout(() => {
    mainWindow.webContents.executeJavaScript(`window.find()`).catch(() => {});
  }, 100);
}

// Open Messenger's own settings/preferences
function openMessengerSettings() {
  mainWindow.webContents.executeJavaScript(`
    (function() {
      // Method 1: Try clicking the gear/cog settings icon directly
      var gearIcon = document.querySelector('[aria-label="Preferences"], [aria-label="Settings"], [data-testid="settings-button"]');
      if (gearIcon) {
        gearIcon.click();
        return 'found-gear';
      }

      // Method 2: Find your profile picture in the icon bar and click it
      var allImages = document.querySelectorAll('img');
      var profileImg = null;
      var lowestY = 0;

      allImages.forEach(function(img) {
        var rect = img.getBoundingClientRect();
        // Look for small circular profile pic on the left side, near bottom
        if (rect.width >= 24 && rect.width <= 40 && rect.left < 80 && rect.top > lowestY) {
          lowestY = rect.top;
          profileImg = img;
        }
      });

      if (profileImg) {
        var btn = profileImg.closest('[role="button"], button, a, [tabindex="0"]');
        if (btn) {
          btn.click();
          return 'clicked-profile';
        }
      }

      // Method 3: Look for avatar container with specific structure
      var avatars = document.querySelectorAll('[role="navigation"] [role="button"]');
      var bottomBtn = null;
      var maxBottom = 0;

      avatars.forEach(function(btn) {
        var rect = btn.getBoundingClientRect();
        if (rect.left < 80 && rect.bottom > maxBottom) {
          maxBottom = rect.bottom;
          bottomBtn = btn;
        }
      });

      if (bottomBtn) {
        bottomBtn.click();
        return 'clicked-bottom-btn';
      }

      return 'not-found';
    })();
  `).then(result => {
    // If we clicked the profile, wait and then look for Preferences option
    if (result === 'clicked-profile' || result === 'clicked-bottom-btn') {
      setTimeout(() => {
        mainWindow.webContents.executeJavaScript(
          '(function() {' +
          '  var menuItems = document.querySelectorAll("[role=menuitem], [role=button]");' +
          '  for (var i = 0; i < menuItems.length; i++) {' +
          '    var text = menuItems[i].textContent.toLowerCase();' +
          '    if (text.includes("preference") || text.includes("setting")) {' +
          '      menuItems[i].click();' +
          '      return true;' +
          '    }' +
          '  }' +
          '  return false;' +
          '})();'
        ).catch(() => {});
      }, 500);
    }
  }).catch(() => {});
}

// Picture-in-Picture for video calls
function togglePictureInPicture() {
  mainWindow.webContents.executeJavaScript(`
    (function() {
      var video = document.querySelector('video');
      if (video) {
        if (document.pictureInPictureElement) {
          document.exitPictureInPicture();
        } else if (document.pictureInPictureEnabled) {
          video.requestPictureInPicture();
        }
        return true;
      }
      return false;
    })();
  `).catch(() => {});
}

// Cached paths for faster window creation
const settingsHtmlPath = path.join(__dirname, 'settings.html');
const shortcutsHtmlPath = path.join(__dirname, 'shortcuts.html');
const preloadPath = path.join(__dirname, 'preload.js');

function openSettings() {
  if (settingsWindow) {
    settingsWindow.focus();
    return;
  }

  settingsWindow = new BrowserWindow({
    width: 420,
    height: 680,
    resizable: false,
    minimizable: false,
    maximizable: false,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 12, y: 12 },
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: preloadPath,
    },
    parent: mainWindow,
    modal: false,
    show: false,
  });

  settingsWindow.loadFile(settingsHtmlPath);

  settingsWindow.once('ready-to-show', () => {
    settingsWindow.show();
  });

  settingsWindow.on('closed', () => {
    settingsWindow = null;
  });
}

function openShortcuts() {
  if (shortcutsWindow) {
    shortcutsWindow.focus();
    return;
  }

  shortcutsWindow = new BrowserWindow({
    width: 360,
    height: 520,
    resizable: false,
    minimizable: false,
    maximizable: false,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 12, y: 12 },
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: preloadPath,
    },
    parent: settingsWindow || mainWindow,
    modal: false,
    show: false,
  });

  shortcutsWindow.loadFile(shortcutsHtmlPath);

  shortcutsWindow.once('ready-to-show', () => {
    shortcutsWindow.show();
  });

  shortcutsWindow.on('closed', () => {
    shortcutsWindow = null;
  });
}

// IPC handlers for settings
ipcMain.handle('get-settings', () => {
  return settings;
});

ipcMain.handle('get-version', () => {
  return appVersion;
});

ipcMain.on('setting-changed', (_, { key, value }) => {
  settings[key] = value;
  saveSettings();

  // Apply changes
  if (key === 'fontSize') {
    applyFontSize();
  } else if (key === 'startAtLogin') {
    app.setLoginItemSettings({ openAtLogin: value });
  } else if (key === 'focusMode') {
    applyFocusMode(value);
    createMenu();
  } else if (key === 'showIconBar') {
    applyHideIconBar(!value);
    createMenu();
  } else if (key === 'spellCheckLanguages') {
    // Update spell checker languages
    session.defaultSession.setSpellCheckerLanguages(value);
  } else if (key === 'badgeShowCount') {
    // Update badge immediately when setting changes
    if (unreadCount > 0) {
      app.dock?.setBadge(value ? String(unreadCount) : '•');
    }
  }
  // notificationSound and notificationPreview are used directly from settings
});

// Get available spell check languages
ipcMain.handle('get-spell-check-languages', () => {
  return session.defaultSession.availableSpellCheckerLanguages;
});

ipcMain.on('open-shortcuts', () => {
  openShortcuts();
});

ipcMain.on('open-messenger-settings', () => {
  openMessengerSettings();
  if (settingsWindow) {
    settingsWindow.close();
  }
});

function createMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: app.name,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        {
          label: 'Preferences...',
          accelerator: 'CmdOrCtrl+,',
          click: openSettings,
        },
        { type: 'separator' },
        {
          label: 'Start at Login',
          type: 'checkbox',
          checked: settings.startAtLogin,
          click: (menuItem) => {
            settings.startAtLogin = menuItem.checked;
            saveSettings();
            app.setLoginItemSettings({ openAtLogin: menuItem.checked });
          },
        },
        {
          label: 'Hide to Tray on Close',
          type: 'checkbox',
          checked: settings.hideToTray,
          click: (menuItem) => {
            settings.hideToTray = menuItem.checked;
            saveSettings();
          },
        },
        { type: 'separator' },
        { label: 'Log Out', click: () => { session.defaultSession.clearStorageData(); mainWindow.loadURL('https://www.messenger.com/'); }},
        { type: 'separator' },
        { label: 'Quit', accelerator: 'CmdOrCtrl+Q', click: () => { app.isQuitting = true; app.quit(); }},
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
        { type: 'separator' },
        { label: 'Find in Conversation', accelerator: 'CmdOrCtrl+F', click: findInConversation },
      ],
    },
    {
      label: 'View',
      submenu: [
        {
          label: 'Focus Mode',
          type: 'checkbox',
          checked: settings.focusMode,
          accelerator: 'CmdOrCtrl+Shift+F',
          click: (menuItem) => {
            settings.focusMode = menuItem.checked;
            saveSettings();
            applyFocusMode(menuItem.checked);
          },
        },
        { type: 'separator' },
        {
          label: 'Zoom In',
          accelerator: 'CmdOrCtrl+=',
          click: () => {
            settings.fontSize = Math.min(settings.fontSize + 10, 150);
            saveSettings();
            applyFontSize();
          },
        },
        {
          label: 'Zoom Out',
          accelerator: 'CmdOrCtrl+-',
          click: () => {
            settings.fontSize = Math.max(settings.fontSize - 10, 70);
            saveSettings();
            applyFontSize();
          },
        },
        {
          label: 'Reset Zoom',
          accelerator: 'CmdOrCtrl+0',
          click: () => {
            settings.fontSize = 100;
            saveSettings();
            applyFontSize();
          },
        },
        { type: 'separator' },
        { role: 'reload' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Chats',
      submenu: [
        { label: 'Search Chats', accelerator: 'CmdOrCtrl+K', click: focusSearch },
        { label: 'New Message', accelerator: 'CmdOrCtrl+N', click: newMessage },
        { type: 'separator' },
        { label: 'Messenger Settings', accelerator: 'CmdOrCtrl+Shift+,', click: openMessengerSettings },
        { type: 'separator' },
        ...([1,2,3,4,5,6,7,8,9].map(n => ({
          label: `Chat ${n}`,
          accelerator: `CmdOrCtrl+${n}`,
          click: () => selectChat(n - 1),
        }))),
      ],
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { label: 'Close', accelerator: 'CmdOrCtrl+W', click: () => mainWindow.close() },
        { type: 'separator' },
        {
          label: 'Picture in Picture',
          accelerator: 'CmdOrCtrl+Shift+P',
          click: togglePictureInPicture,
        },
      ],
    },
  ]));
}

app.whenReady().then(async () => {
  // Memory optimization: clear old cache data on startup (keeps it lean)
  session.defaultSession.clearCache().catch(() => {});

  // Request notification permission on startup
  requestNotificationPermission();

  // Apply start at login setting
  app.setLoginItemSettings({ openAtLogin: settings.startAtLogin });

  createWindow();
  createMenu();

  // Memory optimization: periodic cache cleanup (every 30 minutes)
  setInterval(() => {
    if (mainWindow && !mainWindow.isVisible()) {
      session.defaultSession.clearCache().catch(() => {});
    }
  }, 30 * 60 * 1000);

  // Create tray with unread badge support
  setTimeout(() => {
    const icon = nativeImage.createFromPath(path.join(__dirname, '../assets/icon.png'));
    tray = new Tray(icon.resize({ width: 20, height: 20 }));
    tray.setToolTip('Messenger');
    tray.on('click', () => {
      if (mainWindow.isVisible()) {
        mainWindow.focus();
      } else {
        mainWindow.show();
      }
    });
    // Right-click menu for tray
    tray.on('right-click', () => {
      const contextMenu = Menu.buildFromTemplate([
        { label: 'Show Messenger', click: () => mainWindow.show() },
        { type: 'separator' },
        { label: 'Quit', click: () => { app.isQuitting = true; app.quit(); }},
      ]);
      tray.popUpContextMenu(contextMenu);
    });
    updateTrayTitle();
  }, 1000);

  // Global shortcut
  globalShortcut.register('Control+Shift+M', () => {
    mainWindow.isVisible() ? mainWindow.hide() : mainWindow.show();
  });

  app.on('activate', () => mainWindow.show());
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  app.isQuitting = true;
});

app.on('will-quit', () => globalShortcut.unregisterAll());
