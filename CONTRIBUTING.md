# Contributing to MiniC

Thank you for your interest in contributing! This project is a university compiler-design assignment, but improvements are welcome.

## Development Setup

```bash
# Clone and install
git clone https://github.com/Ashraf595/minic-compiler.git
cd minic-compiler
npm install

# Run tests
npm test

# Lint and format
npm run lint
npm run format
```

## Project Structure

```
minic-compiler/
├── compiler.js           # All 6 compiler phases (single file currently)
├── index.html            # Web IDE
├── tests/                # Test programs + runner
├── examples/             # Example programs for IDE dropdown
├── .github/workflows/    # CI configuration
├── SUPPORTED_FEATURES.md # Documented C subset
├── README.md
└── package.json
```

## Adding a Test

1. Create a new `.c` file in `tests/` (e.g., `t11_new_feature.c`)
2. Add it to `TEST_FILES` array in `tests/run_tests.js`
3. Run `npm test` to verify

## Code Style

- 2-space indentation
- Single quotes
- Semicolons required
- Run `npm run format` before committing

## Compiler Phases (in compiler.js)

1. **Preprocessor** - Basic `#include`/`#define` handling
2. **Lexer** - Tokenization with classification tables
3. **Parser** - Recursive descent → AST
4. **Semantic Analyzer** - Symbol tables, type checking, conversions
5. **IR Generator** - Three-address code (TAC)
6. **Optimizer** - 6 passes (const folding, propagation, CSE, DCE, algebraic)
7. **Codegen** - Educational register-machine assembly

## Reporting Issues

- Use the bug report template
- Include the C source that triggers the issue
- Note which phase fails (check the IDE tabs)

## Pull Requests

1. Fork the repo
2. Create a feature branch
3. Add tests for new functionality
4. Ensure `npm test` and `npm run lint` pass
5. Submit PR with description of changes

## Future Improvements (Ideas)

- Split `compiler.js` into ES modules
- Add TypeScript
- Implement `switch` statements
- Add struct memory layout
- Add execution sandbox (WebAssembly?)
