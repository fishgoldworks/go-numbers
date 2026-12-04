'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const settings = {
  name: 'go-numbers',
  package: 'package',
  groups: [
    ['contracts', ['consumer.cts', 'contracts.cts', 'runtime.cts'], 'ES2020'],
    ['es5', ['minimal.cts'], 'ES5'],
    ...['Node16', 'NodeNext'].map((mode) => [
      mode.toLowerCase(),
      ['consumer.cts', 'contracts.cts', 'compiler-options.mts', 'consumer.mts', 'contracts.mts', 'runtime.mts'],
      'ES2020',
      mode
    ]),
    ['bundler', ['compiler-options.mts', 'consumer.mts', 'contracts.mts', 'runtime.mts'], 'ES2020', 'Bundler'],
    ...['Node16', 'NodeNext'].map((mode) => [mode.toLowerCase() + '-es5', ['minimal.cts', 'minimal.mts'], 'ES5', mode]),
    ['bundler-es5', ['minimal.mts'], 'ES5', 'Bundler']
  ],
  exportsOnly: false,
  indexChecks: true,
  emit: 'runtime.ts'
};

// Keep the current compiler's complete module/emit suite in test-types.js.
// This runner reuses its contracts in an isolated legacy consumer, including
// rejection assertions on compilers predating @ts-expect-error (TypeScript 3.9).
function check({
  compiler = require.resolve('typescript/lib/tsc.js'),
  directory = path.join(root, settings.package)
} = {}) {
  const reported = execFileSync(process.execPath, [compiler, '--version'], { encoding: 'utf8', timeout: 30000 }).trim();
  const identity = /^Version (\d+)\.(\d+)\.([\w.+-]+)$/.exec(reported);

  assert.ok(identity, 'Selected compiler must report a TypeScript version: ' + reported);
  const selectedVersion = reported.slice('Version '.length);
  const version = [Number(identity[1]), Number(identity[2])];
  const native = version[0] >= 7;
  const compilerRoot = path.resolve(compiler, '../..');
  const ts = native ? undefined : require(path.join(compilerRoot, 'lib/typescript.js'));

  if (ts) {
    assert.equal(ts.version, selectedVersion, 'Selected compiler CLI/API versions must match.');
  }

  const atLeast = (major, minor) => version[0] > major || (version[0] === major && version[1] >= minor);
  const modern = atLeast(4, 9) ? undefined : require('typescript');
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), settings.name + '-typescript-'));

  try {
    const installed = path.join(temporary, 'node_modules', settings.name);

    fs.mkdirSync(installed, { recursive: true });
    // Copy only consumer files when this library publishes its repository root.
    const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
    const entries =
      settings.package === '.'
        ? [...manifest.files, 'package.json', 'README.md', 'LICENSE']
        : fs.readdirSync(directory);

    for (const entry of entries) {
      const from = path.join(directory, entry);

      if (fs.existsSync(from)) fs.cpSync(from, path.join(installed, entry), { recursive: true });
    }

    fs.writeFileSync(path.join(temporary, 'package.json'), '{"private":true}');
    let checked = 0;
    let rejected = 0;

    for (const [group, names, lib, mode] of settings.groups) {
      if ((mode === 'Node16' || mode === 'NodeNext') && !atLeast(4, 7)) continue;
      if (mode === 'Bundler' && !atLeast(5, 0)) continue;
      const folder = path.join(temporary, group);

      fs.mkdirSync(folder);
      const expectations = new Map();
      const files = [];

      for (const name of names) {
        let source = fs.readFileSync(path.join(root, 'test/types', name), 'utf8');

        // Type-only import markers affect emit, not these compile-only assertions.
        if (!atLeast(4, 5))
          source = source.replace(/import[\s\S]*?from\s+['"][^'"]+['"];?/g, (statement) =>
            statement.replace(/\btype /g, '')
          );
        if ((!atLeast(4, 9) && source.includes('satisfies')) || !atLeast(3, 4)) {
          // Preserve contextual typing AND inferred expression types; an assertion
          // cast or a broad variable annotation would hide rejected callback results.
          const ast = modern.createSourceFile(name, source, modern.ScriptTarget.Latest, true);
          const edits = [];
          let contextual = false;

          function literalType(expression) {
            if (modern.isArrayLiteralExpression(expression)) {
              return 'Readonly<[' + expression.elements.map(literalType).join(', ') + ']>';
            }

            if (modern.isObjectLiteralExpression(expression)) {
              return (
                '{' +
                expression.properties
                  .map(
                    (property) => 'readonly ' + property.name.getText(ast) + ': ' + literalType(property.initializer)
                  )
                  .join('; ') +
                '}'
              );
            }

            return expression.getText(ast);
          }

          function visit(node) {
            if (!atLeast(3, 4) && modern.isAsExpression(node) && node.type.getText(ast) === 'const')
              edits.push([
                node.getStart(ast),
                node.end,
                node.expression.getText(ast) + ' as ' + literalType(node.expression)
              ]);
            else if (
              !atLeast(3, 4) &&
              modern.isTypeOperatorNode(node) &&
              node.operator === modern.SyntaxKind.ReadonlyKeyword
            )
              edits.push([node.getStart(ast), node.end, 'Readonly<' + node.type.getText(ast) + '>']);
            else if (modern.isSatisfiesExpression(node)) {
              contextual = true;
              edits.push([
                node.getStart(ast),
                node.end,
                '__conforms<' + node.type.getText(ast) + '>()(' + node.expression.getText(ast) + ')'
              ]);
            } else modern.forEachChild(node, visit);
          }

          visit(ast);
          for (const [start, end, text] of edits.sort((a, b) => b[0] - a[0]))
            source = source.slice(0, start) + text + source.slice(end);
          if (contextual) source = 'declare function __conforms<Shape>(): <T extends Shape>(value: T) => T;\n' + source;
        }

        source = source.replace(/@ts-expect-error/g, '@expected-error');
        const filename = path.join(folder, mode ? name : name.replace(/\.[cm]ts$/, '.ts'));
        const lines = source.split(/\r?\n/);

        lines.forEach((line, index) => {
          if (!/^\s*\/\/\s*@expected-error\b/.test(line)) {
            return;
          }

          let next = index + 1;

          while (next < lines.length && /^\s*(\/\/.*)?$/.test(lines[next])) next++;
          expectations.set(filename.replace(/\\/g, '/') + ':' + (next + 1), false);
        });
        fs.writeFileSync(filename, source);
        files.push(filename);
      }

      const options = {
        strict: true,
        noEmit: true,
        skipLibCheck: false,
        types: [],
        target: lib === 'ES5' ? (native ? 'ES2015' : 'ES5') : atLeast(3, 8) ? 'ES2020' : 'ESNext',
        lib: [lib === 'ES2020' && !atLeast(3, 8) ? 'ESNext' : lib],
        module: mode === 'Bundler' ? 'ESNext' : mode || (native || settings.exportsOnly ? 'NodeNext' : 'commonjs'),
        moduleResolution: mode || (native || settings.exportsOnly ? 'NodeNext' : 'node'),
        esModuleInterop: true
      };

      // Retain the legacy resolver/ES5 targets on TS6; TS7 removed both.
      // lib:ES5 remains an ambient-dependency check with a supported TS7 target.
      if (version[0] === 6) {
        options.ignoreDeprecations = '6.0';
      }

      if (atLeast(4, 1)) options.noUncheckedIndexedAccess = true;
      if (atLeast(4, 4)) {
        options.exactOptionalPropertyTypes = true;
        options.useUnknownInCatchVariables = true;
      }

      if (atLeast(4, 2) && settings.indexChecks) options.noPropertyAccessFromIndexSignature = true;
      for (const exact of atLeast(4, 4) ? [false, true] : [undefined]) {
        if (exact !== undefined) options.exactOptionalPropertyTypes = exact;
        for (const location of expectations.keys()) expectations.set(location, false);
        if (native) {
          const config = path.join(temporary, 'tsconfig.native.json');

          fs.writeFileSync(config, JSON.stringify({ compilerOptions: options, files }));
          const run = spawnSync(process.execPath, [compiler, '--project', config, '--pretty', 'false'], {
            cwd: temporary,
            encoding: 'utf8',
            timeout: 120000,
            maxBuffer: 8 * 1024 * 1024
          });

          assert.ifError(run.error);
          assert.equal(run.signal, null, 'Selected native compiler was interrupted.');
          assert.ok([0, 1, 2].includes(run.status), 'Unexpected native compiler exit: ' + run.status);
          assert.equal(run.stderr.trim(), '', run.stderr);
          const unexpected = [];
          let hasDiagnostic = false;

          for (const line of run.stdout.split(/\r?\n/)) {
            if (!line.trim()) {
              continue;
            }

            const diagnostic = /^(.+)\((\d+),(\d+)\): error TS(\d+):/.exec(line);

            if (diagnostic) {
              hasDiagnostic = true;
              const key = path.resolve(temporary, diagnostic[1]).replace(/\\/g, '/') + ':' + diagnostic[2];
              const code = Number(diagnostic[4]);

              // Syntax errors must not satisfy semantic misuse assertions.
              if (code >= 2000 && expectations.has(key)) {
                expectations.set(key, true);
              } else {
                unexpected.push(line);
              }
            } else if (!hasDiagnostic || !/^\s/.test(line)) {
              unexpected.push(line);
            }
          }

          const missing = [...expectations].filter(([, hit]) => !hit).map(([location]) => location);

          assert.equal(
            unexpected.length + missing.length,
            0,
            run.stdout + '\nExpected a rejected call at:\n' + missing.join('\n')
          );
          assert.equal(run.status === 0, !hasDiagnostic, 'Native compiler status must agree with its diagnostics.');
          continue;
        }

        const parsed = ts.parseJsonConfigFileContent({ compilerOptions: options, files }, ts.sys, temporary);
        const program = ts.createProgram(parsed.fileNames, parsed.options);
        const unexpected = [
          ...parsed.errors,
          ...program.getOptionsDiagnostics(),
          ...program.getGlobalDiagnostics(),
          ...program.getSyntacticDiagnostics()
        ];

        for (const diagnostic of program.getSemanticDiagnostics()) {
          const key =
            diagnostic.file &&
            diagnostic.file.fileName.replace(/\\/g, '/') +
              ':' +
              (diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start).line + 1);

          if (key && expectations.has(key)) expectations.set(key, true);
          else unexpected.push(diagnostic);
        }

        const missing = [...expectations].filter(([, hit]) => !hit).map(([location]) => location);
        const diagnostics = ts.formatDiagnostics(unexpected, {
          getCanonicalFileName: (f) => f,
          getCurrentDirectory: () => temporary,
          getNewLine: () => '\n'
        });

        assert.equal(
          unexpected.length + missing.length,
          0,
          diagnostics + '\nExpected a rejected call at:\n' + missing.join('\n')
        );
      }

      checked += files.length;
      rejected += expectations.size;
    }

    if (settings.emit) {
      const filename = path.join(temporary, 'emitted.ts');

      fs.copyFileSync(path.join(temporary, 'contracts', settings.emit.replace(/\.[cm]ts$/, '.ts')), filename);
      execFileSync(
        process.execPath,
        [
          compiler,
          '--strict',
          '--skipLibCheck',
          'false',
          '--target',
          'ES2017',
          '--module',
          native ? 'NodeNext' : 'commonjs',
          '--moduleResolution',
          native ? 'NodeNext' : 'node',
          ...(version[0] === 6 ? ['--ignoreDeprecations', '6.0'] : []),
          '--noEmitOnError',
          '--esModuleInterop',
          '--outDir',
          path.join(temporary, 'output'),
          filename
        ],
        { cwd: temporary, stdio: 'inherit' }
      );
      execFileSync(process.execPath, [path.join(temporary, 'output/emitted.js')], { cwd: temporary, stdio: 'inherit' });
    }

    console.log(
      'TypeScript ' +
        selectedVersion +
        ': ' +
        checked +
        ' shared consumer fixtures and ' +
        rejected +
        ' required rejections passed (strict, skipLibCheck=false, types=[]).'
    );
  } finally {
    const resolved = path.resolve(temporary);

    assert.equal(path.dirname(resolved), path.resolve(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith(settings.name + '-typescript-'));
    fs.rmSync(resolved, { recursive: true, force: true });
  }
}

module.exports = check;
if (require.main === module) {
  const options = {};
  const args = process.argv.slice(2);

  while (args.length) {
    const flag = args.shift();

    if (!['--compiler', '--package'].includes(flag) || !args.length)
      throw new Error(
        'Usage: node scripts/test-types-compat.js [--compiler path/to/tsc.js] [--package built-or-installed-package]'
      );
    options[flag === '--compiler' ? 'compiler' : 'directory'] = path.resolve(args.shift());
  }

  check(options);
}
