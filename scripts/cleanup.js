const fs = require('fs');
const path = require('path');

const appPath = process.argv[2];
if (!appPath) {
  console.log('Usage: node cleanup.js <app-path>');
  process.exit(1);
}

const resourcesPath = path.join(appPath, 'Contents/Frameworks/Electron Framework.framework/Versions/A/Resources');

// Keep only English locales
const keepLocales = ['en.lproj', 'en_US.lproj', 'en-US.lproj', 'en_GB.lproj', 'en-GB.lproj', 'Base.lproj'];

if (fs.existsSync(resourcesPath)) {
  const items = fs.readdirSync(resourcesPath);
  let removed = 0;

  items.forEach(item => {
    if (item.endsWith('.lproj') && !keepLocales.includes(item)) {
      const itemPath = path.join(resourcesPath, item);
      fs.rmSync(itemPath, { recursive: true });
      removed++;
    }
  });

  console.log(`Removed ${removed} unused locale folders`);
} else {
  console.log('Resources path not found:', resourcesPath);
}
