const { minify } = require('terser');
const fs = require('fs');
const path = require('path');

const srcDir = path.join(__dirname, '../src');

const terserOptions = {
  compress: {
    dead_code: true,
    drop_console: false,
    drop_debugger: true,
    passes: 2
  },
  mangle: {
    toplevel: false
  },
  format: {
    comments: false
  }
};

async function minifyFile(filePath) {
  const code = fs.readFileSync(filePath, 'utf8');

  try {
    const result = await minify(code, terserOptions);
    fs.writeFileSync(filePath, result.code);
    const originalSize = Buffer.byteLength(code, 'utf8');
    const minifiedSize = Buffer.byteLength(result.code, 'utf8');
    const savings = ((1 - minifiedSize / originalSize) * 100).toFixed(1);
    console.log(`Minified: ${path.basename(filePath)} (${savings}% smaller)`);
  } catch (err) {
    console.error(`Error minifying ${filePath}:`, err.message);
  }
}

async function main() {
  const files = fs.readdirSync(srcDir);

  for (const file of files) {
    if (file.endsWith('.js')) {
      await minifyFile(path.join(srcDir, file));
    }
  }
}

main().catch(console.error);
