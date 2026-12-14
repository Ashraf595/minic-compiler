const fs = require('fs');
const path = require('path');
const MiniC = require('../compiler.js');

const TEST_DIR = __dirname;
const TEST_FILES = [
    { file: 't1_hello.c', shouldPass: true, name: 'T1 Hello World' },
    { file: 't2_arithmetic.c', shouldPass: true, name: 'T2 Arithmetic' },
    { file: 't3_type_conversion.c', shouldPass: true, name: 'T3 Type Conversion' },
    { file: 't4_if_else.c', shouldPass: true, name: 'T4 If-Else' },
    { file: 't5_loop.c', shouldPass: true, name: 'T5 Loop' },
    { file: 't6_function.c', shouldPass: true, name: 'T6 Function' },
    { file: 't7_array.c', shouldPass: true, name: 'T7 Array' },
    { file: 't8_pointer.c', shouldPass: true, name: 'T8 Pointer' },
    { file: 't9_struct.c', shouldPass: true, name: 'T9 Struct' },
    { file: 't10_invalid.c', shouldPass: false, name: 'T10 Invalid Program' },
];

function runTest(test) {
    const filePath = path.join(TEST_DIR, test.file);
    const source = fs.readFileSync(filePath, 'utf-8');

    try {
        const result = MiniC.compile(source);

        if (test.shouldPass) {
            if (result.errors && result.errors.length > 0) {
                return { passed: false, name: test.name, error: `Unexpected errors: ${result.errors.map(e => e.message).join('; ')}` };
            }
            return { passed: true, name: test.name };
        } else {
            if (result.errors && result.errors.length > 0) {
                return { passed: true, name: test.name };
            }
            return { passed: false, name: test.name, error: 'Expected syntax error but compilation succeeded' };
        }
    } catch (e) {
        if (test.shouldPass) {
            return { passed: false, name: test.name, error: `Exception: ${e.message}` };
        }
        return { passed: true, name: test.name };
    }
}

console.log('Running MiniC test suite...\n');

let passed = 0;
let failed = 0;

for (const test of TEST_FILES) {
    const result = runTest(test);
    if (result.passed) {
        console.log(`[PASS] ${result.name}`);
        passed++;
    } else {
        console.log(`[FAIL] ${result.name}`);
        console.log(`        ${result.error}`);
        failed++;
    }
}

console.log(`\n${passed}/${TEST_FILES.length} tests passed.`);

if (failed > 0) {
    process.exit(1);
}