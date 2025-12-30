const { minify } = require('terser');
const fs = require('fs');
const path = require('path');

const srcDir = path.join(__dirname, '../src');
const distDir = path.join(__dirname, '../dist-src');

// Terser options
const terserOptions = {
  compress: {
    dead_code: true,
    drop_console: false, // Keep console for debugging
    drop_debugger: true,
    passes: 2
  },
  mangle: {
    toplevel: false // Don't mangle top-level names (Electron needs them)
  },
  format: {
    comments: false
  }
};

async function minifyFile(inputPath, outputPath) {
  const code = fs.readFileSync(inputPath, 'utf8');

  // Skip HTML files
  if (inputPath.endsWith('.html')) {
    fs.copyFileSync(inputPath, outputPath);
    console.log(`Copied: ${path.basename(inputPath)}`);
    return;
  }

  // Minify JS files
  if (inputPath.endsWith('.js')) {
    try {
      const result = await minify(code, terserOptions);
      fs.writeFileSync(outputPath, result.code);
      const originalSize = Buffer.byteLength(code, 'utf8');
      const minifiedSize = Buffer.byteLength(result.code, 'utf8');
      const savings = ((1 - minifiedSize / originalSize) * 100).toFixed(1);
      console.log(`Minified: ${path.basename(inputPath)} (${savings}% smaller)`);
    } catch (err) {
      console.error(`Error minifying ${inputPath}:`, err.message);
      fs.copyFileSync(inputPath, outputPath);
    }
    return;
  }

  // Copy other files
  fs.copyFileSync(inputPath, outputPath);
}

async function main() {
  // Create dist-src directory
  if (!fs.existsSync(distDir)) {
    fs.mkdirSync(distDir, { recursive: true });
  }

  // Get all files in src
  const files = fs.readdirSync(srcDir);

  console.log('Minifying source files...\n');

  for (const file of files) {
    const inputPath = path.join(srcDir, file);
    const outputPath = path.join(distDir, file);

    // Skip directories
    if (fs.statSync(inputPath).isDirectory()) continue;

    await minifyFile(inputPath, outputPath);
  }

  console.log('\nMinification complete!');
}

main().catch(console.error);
