const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const srcDir = path.join(__dirname, '../src');
const backupDir = path.join(__dirname, '../src-backup');

// Backup original source
console.log('Backing up source files...');
if (fs.existsSync(backupDir)) {
  fs.rmSync(backupDir, { recursive: true });
}
fs.mkdirSync(backupDir);

const files = fs.readdirSync(srcDir);
files.forEach(file => {
  fs.copyFileSync(path.join(srcDir, file), path.join(backupDir, file));
});

try {
  // Run minification (overwrites src files)
  console.log('\nMinifying...');
  execSync('node scripts/minify-inplace.js', { stdio: 'inherit' });

  // Run electron-builder
  console.log('\nBuilding...');
  execSync('electron-builder --mac --arm64', { stdio: 'inherit' });

  // Run cleanup
  console.log('\nCleaning up locales...');
  execSync('node scripts/cleanup.js dist/mac-arm64/Messenger.app', { stdio: 'inherit' });

  // Create DMG with Applications shortcut
  console.log('\nCreating DMG with Applications shortcut...');
  execSync('rm -f dist/*.dmg dist/*.blockmap', { stdio: 'inherit' });

  // Create temp folder with app and Applications symlink
  execSync('rm -rf dist/dmg-contents && mkdir -p dist/dmg-contents', { stdio: 'inherit' });
  execSync('cp -R dist/mac-arm64/Messenger.app dist/dmg-contents/', { stdio: 'inherit' });
  execSync('ln -s /Applications dist/dmg-contents/Applications', { stdio: 'inherit' });

  // Create DMG from temp folder
  execSync('hdiutil create -volname Messenger -srcfolder dist/dmg-contents -ov -format UDBZ dist/Messenger-1.0.0-arm64.dmg', { stdio: 'inherit' });

  // Cleanup temp folder
  execSync('rm -rf dist/dmg-contents', { stdio: 'inherit' });

  console.log('\nBuild complete!');
} finally {
  // Restore original source
  console.log('\nRestoring source files...');
  files.forEach(file => {
    fs.copyFileSync(path.join(backupDir, file), path.join(srcDir, file));
  });
  fs.rmSync(backupDir, { recursive: true });
}
