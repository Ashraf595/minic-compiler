/* ============================================================
   MINI-C COMPILER ENGINE
   Real 6-phase pipeline: Lexer -> Parser -> Semantic -> TAC ->
   Optimizer -> Target Codegen. No hardcoded phase output --
   every result below is computed from the actual source text
   passed to compile().
   Supported C subset is documented in SUPPORTED_FEATURES.md.
   ============================================================ */

(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.MiniC = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ------------------------------------------------------------
   0. PREPROCESSOR (basic)
   - Strips // and (delegated to lexer) leaves /* *\/ to lexer
   - Handles #include <x> / "x"  -> recorded, line blanked
   - Handles #define NAME VALUE  -> simple object-like macro,
     textual substitution (no function-like macros, no #if)
   - #ifdef/#ifndef/#if/#else/#endif -> NOT evaluated; block is
     always kept (documented limitation)
   ------------------------------------------------------------ */
  function preprocess(source) {
    const lines = source.split('\n');
    const includes = [];
    const defines = {};
    const outLines = [];

    for (let i = 0; i < lines.length; i++) {
      let line = lines[i];
      const trimmed = line.trim();
      if (trimmed.startsWith('#')) {
        const m1 = trimmed.match(/^#\s*include\s*[<"]([^>"]+)[>"]/);
        const m2 = trimmed.match(/^#\s*define\s+(\w+)\s+(.*)$/);
        if (m1) includes.push(m1[1]);
        else if (m2) defines[m2[1]] = m2[2].trim();
        // ifdef/ifndef/if/else/endif/pragma: recorded but not evaluated
        outLines.push(''); // blank so line numbers stay aligned
        continue;
      }
      outLines.push(line);
    }

    let text = outLines.join('\n');
    // apply simple object-like macro substitution (whole-word)
    for (const name in defines) {
      if (!defines[name]) continue;
      const re = new RegExp('\\b' + name + '\\b', 'g');
      text = text.replace(re, defines[name]);
    }

    return { text, includes, defines };
  }

  /* ------------------------------------------------------------
   1. LEXICAL ANALYSIS
   ------------------------------------------------------------ */
  const KEYWORDS = new Set([
    'int',
    'float',
    'double',
    'char',
    'void',
    'signed',
    'unsigned',
    'short',
    'long',
    'if',
    'else',
    'switch',
    'case',
    'default',
    'while',
    'do',
    'for',
    'break',
    'continue',
    'return',
    'struct',
    'union',
    'enum',
    'typedef',
    'const',
    'static',
    'extern',
    'volatile',
    'sizeof',
  ]);

  const PUNCT_MULTI = [
    '<<=',
    '>>=',
    '...',
    '->',
    '++',
    '--',
    '<<',
    '>>',
    '<=',
    '>=',
    '==',
    '!=',
    '&&',
    '||',
    '+=',
    '-=',
    '*=',
    '/=',
    '%=',
    '&=',
    '|=',
    '^=',
  ];

  class Token {
    constructor(type, value, line, col, start, end) {
      this.type = type;
      this.value = value;
      this.line = line;
      this.col = col;
      this.start = start;
      this.end = end;
    }
  }

  function lex(text) {
    const tokens = [];
    const errors = [];
    let i = 0,
      line = 1,
      col = 1;
    const n = text.length;

    function advance(k = 1) {
      for (let j = 0; j < k; j++) {
        if (text[i] === '\n') {
          line++;
          col = 1;
        } else {
          col++;
        }
        i++;
      }
    }
    function push(type, value, ln, cl, start) {
      tokens.push(new Token(type, value, ln, cl, start, i));
    }

    while (i < n) {
      const c = text[i];

      // whitespace
      if (c === ' ' || c === '\t' || c === '\r' || c === '\n') {
        advance();
        continue;
      }

      const startLine = line,
        startCol = col,
        start = i;

      // line comment
      if (c === '/' && text[i + 1] === '/') {
        while (i < n && text[i] !== '\n') advance();
        continue;
      }
      // block comment
      if (c === '/' && text[i + 1] === '*') {
        advance(2);
        let closed = false;
        while (i < n) {
          if (text[i] === '*' && text[i + 1] === '/') {
            advance(2);
            closed = true;
            break;
          }
          advance();
        }
        if (!closed)
          errors.push({ line: startLine, column: startCol, message: 'Unterminated comment' });
        continue;
      }

      // string literal
      if (c === '"') {
        advance();
        let val = '';
        let closed = false;
        while (i < n) {
          if (text[i] === '"') {
            advance();
            closed = true;
            break;
          }
          if (text[i] === '\n') break;
          if (text[i] === '\\') {
            val += text[i] + (text[i + 1] || '');
            advance(2);
            continue;
          }
          val += text[i];
          advance();
        }
        if (!closed)
          errors.push({
            line: startLine,
            column: startCol,
            message: 'Unterminated string literal',
          });
        push('STRING', val, startLine, startCol, start);
        continue;
      }

      // char literal
      if (c === "'") {
        advance();
        let val = '';
        let closed = false;
        while (i < n) {
          if (text[i] === "'") {
            advance();
            closed = true;
            break;
          }
          if (text[i] === '\n') break;
          if (text[i] === '\\') {
            val += text[i] + (text[i + 1] || '');
            advance(2);
            continue;
          }
          val += text[i];
          advance();
        }
        if (!closed)
          errors.push({
            line: startLine,
            column: startCol,
            message: 'Unterminated character literal',
          });
        push('CHAR_LIT', val, startLine, startCol, start);
        continue;
      }

      // number
      if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(text[i + 1] || ''))) {
        let val = '';
        let isFloat = false;
        while (i < n && /[0-9]/.test(text[i])) {
          val += text[i];
          advance();
        }
        if (text[i] === '.') {
          isFloat = true;
          val += text[i];
          advance();
          while (i < n && /[0-9]/.test(text[i])) {
            val += text[i];
            advance();
          }
        }
        if (text[i] === 'e' || text[i] === 'E') {
          isFloat = true;
          val += text[i];
          advance();
          if (text[i] === '+' || text[i] === '-') {
            val += text[i];
            advance();
          }
          while (i < n && /[0-9]/.test(text[i])) {
            val += text[i];
            advance();
          }
        }
        // suffixes f/F/l/L/u/U
        let sfx = '';
        while (i < n && /[fFlLuU]/.test(text[i])) {
          sfx += text[i];
          advance();
        }
        if (/[fF]/.test(sfx)) isFloat = true;
        // malformed number check: trailing letters that aren't valid suffix
        if (i < n && /[A-Za-z_]/.test(text[i])) {
          let bad = '';
          while (i < n && /[A-Za-z0-9_]/.test(text[i])) {
            bad += text[i];
            advance();
          }
          errors.push({
            line: startLine,
            column: startCol,
            message: `Malformed number literal '${val}${sfx}${bad}'`,
          });
          continue;
        }
        push(isFloat ? 'FLOAT_LIT' : 'INT_LIT', val, startLine, startCol, start);
        continue;
      }

      // identifier / keyword
      if (/[A-Za-z_]/.test(c)) {
        let val = '';
        while (i < n && /[A-Za-z0-9_]/.test(text[i])) {
          val += text[i];
          advance();
        }
        if (KEYWORDS.has(val)) push('KEYWORD', val, startLine, startCol, start);
        else push('IDENT', val, startLine, startCol, start);
        continue;
      }

      // multi-char punctuation
      let matched = null;
      for (const p of PUNCT_MULTI) {
        if (text.startsWith(p, i)) {
          matched = p;
          break;
        }
      }
      if (matched) {
        push('OP', matched, startLine, startCol, start);
        advance(matched.length);
        continue;
      }

      // single-char punctuation
      if ('+-*/%=<>!&|^~'.includes(c)) {
        push('OP', c, startLine, startCol, start);
        advance();
        continue;
      }
      if ('(){}[];,.:?'.includes(c)) {
        push('PUNCT', c, startLine, startCol, start);
        advance();
        continue;
      }

      // unknown character
      errors.push({ line: startLine, column: startCol, message: `Unexpected character '${c}'` });
      advance();
    }

    push('EOF', null, line, col, i);
    return { tokens, errors };
  }

  function classifyLexicon(tokens) {
    const identifiers = new Map();
    const keywords = new Map();
    const operators = new Map();
    const delimiters = new Map();
    const literals = new Map();
    const strings = new Map();
    const chars = new Map();

    function add(map, key, prefix) {
      if (!map.has(key)) map.set(key, `${prefix}-${map.size + 1}`);
      return map.get(key);
    }

    const stream = [];
    for (const t of tokens) {
      if (t.type === 'EOF') continue;
      let tag;
      if (t.type === 'KEYWORD') {
        tag = add(keywords, t.value, 'KW');
      } else if (t.type === 'IDENT') {
        tag = add(identifiers, t.value, 'ID');
      } else if (t.type === 'OP') {
        tag = add(operators, t.value, 'OP');
      } else if (t.type === 'PUNCT') {
        tag = add(delimiters, t.value, 'DL');
      } else if (t.type === 'INT_LIT' || t.type === 'FLOAT_LIT') {
        tag = add(literals, t.value, 'D');
      } else if (t.type === 'STRING') {
        tag = add(strings, t.value, 'S');
      } else if (t.type === 'CHAR_LIT') {
        tag = add(chars, t.value, 'C');
      }
      stream.push({ type: t.type, value: t.value, tag, line: t.line, col: t.col });
    }

    const toArray = map => Array.from(map.entries()).map(([value, tag]) => ({ value, tag }));

    return {
      stream,
      identifierTable: toArray(identifiers),
      keywordTable: toArray(keywords),
      operatorTable: toArray(operators),
      delimiterTable: toArray(delimiters),
      literalTable: toArray(literals),
      stringTable: toArray(strings),
      charTable: toArray(chars),
    };
  }

  /* ------------------------------------------------------------
   2. SYNTAX ANALYSIS  (recursive-descent parser -> AST)
   ------------------------------------------------------------
   Grammar (informal, subset of C11):

   translation_unit  := (function_def | declaration)*
   function_def      := type_spec declarator '(' params? ')' compound_stmt
   declaration       := type_spec declarator ('=' expr)? (',' declarator ('=' expr)?)* ';'
   declarator        := ('*')* IDENT ('[' INT_LIT? ']')?
   compound_stmt     := '{' statement* '}'
   statement         := compound_stmt | if_stmt | while_stmt | do_while_stmt
                       | for_stmt | return_stmt | break_stmt | continue_stmt
                       | declaration | expr_stmt
   expr              := assignment
   assignment        := logical_or (('=' |'+='|'-='|'*='|'/='|'%=') assignment)?
   logical_or        := logical_and ('||' logical_and)*
   logical_and       := equality ('&&' equality)*
   equality          := relational (('=='|'!=') relational)*
   relational        := additive (('<'|'>'|'<='|'>=') additive)*
   additive          := multiplicative (('+'|'-') multiplicative)*
   multiplicative    := unary (('*'|'/'|'%') unary)*
   unary             := ('-'|'!'|'&'|'*'|'++'|'--') unary | postfix
   postfix           := primary ( '[' expr ']' | '(' args? ')' | '++' | '--' )*
   primary           := IDENT | INT_LIT | FLOAT_LIT | CHAR_LIT | STRING
                       | '(' expr ')'
   ------------------------------------------------------------ */

  const TYPE_KEYWORDS = new Set([
    'int',
    'float',
    'double',
    'char',
    'void',
    'short',
    'long',
    'signed',
    'unsigned',
  ]);
  const QUALIFIERS = new Set(['const', 'static', 'extern', 'volatile']);

  class ParseError extends Error {
    constructor(message, line, column) {
      super(message);
      this.line = line;
      this.column = column;
    }
  }

  let NODE_ID = 0;
  function makeNode(type, props) {
    return Object.assign({ nodeId: `N${++NODE_ID}`, type }, props);
  }

  class Parser {
    constructor(tokens) {
      this.toks = tokens.filter(t => t.type !== 'EOF');
      this.toks.push(tokens[tokens.length - 1]); // EOF
      this.pos = 0;
    }
    peek(k = 0) {
      return this.toks[Math.min(this.pos + k, this.toks.length - 1)];
    }
    cur() {
      return this.peek(0);
    }
    at(type, value) {
      const t = this.cur();
      if (t.type !== type) return false;
      if (value !== undefined && t.value !== value) return false;
      return true;
    }
    atAny(type, values) {
      const t = this.cur();
      return t.type === type && values.includes(t.value);
    }
    advance() {
      const t = this.cur();
      if (t.type !== 'EOF') this.pos++;
      return t;
    }
    expect(type, value) {
      if (!this.at(type, value)) {
        const t = this.cur();
        throw new ParseError(
          `Expected '${value !== undefined ? value : type}' but found '${t.value !== null ? t.value : t.type}'`,
          t.line,
          t.col
        );
      }
      return this.advance();
    }
    isTypeStart() {
      const t = this.cur();
      if (t.type !== 'KEYWORD') return false;
      return (
        TYPE_KEYWORDS.has(t.value) ||
        QUALIFIERS.has(t.value) ||
        t.value === 'struct' ||
        t.value === 'enum'
      );
    }

    parseTranslationUnit() {
      const items = [];
      while (!this.at('EOF')) {
        items.push(this.parseTopLevel());
      }
      return makeNode('TranslationUnit', { children: items, line: 1, col: 1 });
    }

    parseTypeSpec() {
      const parts = [];
      const startTok = this.cur();
      while (
        this.at('KEYWORD') &&
        (TYPE_KEYWORDS.has(this.cur().value) || QUALIFIERS.has(this.cur().value))
      ) {
        parts.push(this.advance().value);
      }
      let members = null;
      if (
        this.at('KEYWORD', 'struct') ||
        this.at('KEYWORD', 'union') ||
        this.at('KEYWORD', 'enum')
      ) {
        parts.push(this.advance().value);
        if (this.at('IDENT')) parts.push(this.advance().value);
        // struct/union/enum body: { member declarations } -- parsed but not laid
        // out in memory; see SUPPORTED_FEATURES.md for this limitation.
        if (this.at('PUNCT', '{')) {
          this.advance();
          members = [];
          while (!this.at('PUNCT', '}') && !this.at('EOF')) {
            if (parts[0] === 'enum') {
              const m = this.expect('IDENT');
              members.push({ name: m.value });
              if (this.at('OP', '=')) {
                this.advance();
                this.parseAssignment();
              }
              if (this.at('PUNCT', ',')) this.advance();
            } else {
              const mt = this.parseTypeSpec();
              let ptr = 0;
              while (this.at('OP', '*')) {
                ptr++;
                this.advance();
              }
              const mn = this.expect('IDENT');
              let isArr = false;
              if (this.at('PUNCT', '[')) {
                this.advance();
                if (!this.at('PUNCT', ']')) this.advance();
                this.expect('PUNCT', ']');
                isArr = true;
              }
              members.push({ type: mt.text, pointerDepth: ptr, name: mn.value, isArray: isArr });
              while (this.at('PUNCT', ',')) {
                this.advance();
                let p2 = 0;
                while (this.at('OP', '*')) {
                  p2++;
                  this.advance();
                }
                const mn2 = this.expect('IDENT');
                members.push({ type: mt.text, pointerDepth: p2, name: mn2.value, isArray: false });
              }
              this.expect('PUNCT', ';');
            }
          }
          this.expect('PUNCT', '}');
        }
      }
      if (parts.length === 0) {
        throw new ParseError(
          `Expected a type specifier but found '${this.cur().value}'`,
          this.cur().line,
          this.cur().col
        );
      }
      const qualifiers = parts.filter(p => QUALIFIERS.has(p));
      const baseParts = parts.filter(p => !QUALIFIERS.has(p));
      return {
        text: baseParts.join(' ') || 'int',
        qualifiers,
        members,
        line: startTok.line,
        col: startTok.col,
      };
    }

    parseTopLevel() {
      const startTok = this.cur();
      const typeSpec = this.parseTypeSpec();
      if (this.at('PUNCT', ';')) {
        // bare struct/union/enum type definition with no declarator, e.g. `struct Point { ... };`
        this.advance();
        return makeNode('TypeDeclaration', {
          baseType: typeSpec.text,
          members: typeSpec.members,
          line: startTok.line,
          col: startTok.col,
        });
      }
      let pointerDepth = 0;
      while (this.at('OP', '*')) {
        pointerDepth++;
        this.advance();
      }
      const nameTok = this.expect('IDENT');

      if (this.at('PUNCT', '(')) {
        // function declaration or definition
        this.advance();
        const params = this.parseParamList();
        this.expect('PUNCT', ')');
        if (this.at('PUNCT', ';')) {
          this.advance();
          return makeNode('FunctionDeclaration', {
            returnType: typeSpec.text,
            pointerDepth,
            name: nameTok.value,
            params,
            line: startTok.line,
            col: startTok.col,
          });
        }
        const body = this.parseCompoundStmt();
        return makeNode('FunctionDefinition', {
          returnType: typeSpec.text,
          pointerDepth,
          name: nameTok.value,
          params,
          body,
          line: startTok.line,
          col: startTok.col,
        });
      }

      // global variable declaration
      const decl = this.parseDeclarationRest(typeSpec, pointerDepth, nameTok, true);
      return decl;
    }

    parseParamList() {
      const params = [];
      if (this.at('PUNCT', ')')) return params;
      if (
        this.at('KEYWORD', 'void') &&
        this.peek(1).type === 'PUNCT' &&
        this.peek(1).value === ')'
      ) {
        this.advance();
        return params;
      }
      for (;;) {
        const t = this.parseTypeSpec();
        let ptr = 0;
        while (this.at('OP', '*')) {
          ptr++;
          this.advance();
        }
        let name = null;
        if (this.at('IDENT')) name = this.advance().value;
        let isArray = false;
        if (this.at('PUNCT', '[')) {
          this.advance();
          this.expect('PUNCT', ']');
          isArray = true;
        }
        params.push({ type: t.text, pointerDepth: ptr, isArray, name });
        if (this.at('PUNCT', ',')) {
          this.advance();
          continue;
        }
        break;
      }
      return params;
    }

    parseCompoundStmt() {
      const startTok = this.expect('PUNCT', '{');
      const stmts = [];
      while (!this.at('PUNCT', '}') && !this.at('EOF')) {
        stmts.push(this.parseStatement());
      }
      this.expect('PUNCT', '}');
      return makeNode('CompoundStatement', {
        children: stmts,
        line: startTok.line,
        col: startTok.col,
      });
    }

    parseStatement() {
      const t = this.cur();
      if (this.at('PUNCT', '{')) return this.parseCompoundStmt();
      if (this.at('KEYWORD', 'if')) return this.parseIf();
      if (this.at('KEYWORD', 'while')) return this.parseWhile();
      if (this.at('KEYWORD', 'do')) return this.parseDoWhile();
      if (this.at('KEYWORD', 'for')) return this.parseFor();
      if (this.at('KEYWORD', 'return')) return this.parseReturn();
      if (this.at('KEYWORD', 'break')) {
        this.advance();
        this.expect('PUNCT', ';');
        return makeNode('BreakStatement', { line: t.line, col: t.col });
      }
      if (this.at('KEYWORD', 'continue')) {
        this.advance();
        this.expect('PUNCT', ';');
        return makeNode('ContinueStatement', { line: t.line, col: t.col });
      }
      if (this.at('PUNCT', ';')) {
        this.advance();
        return makeNode('EmptyStatement', { line: t.line, col: t.col });
      }
      if (this.isTypeStart()) return this.parseDeclarationStmt();
      return this.parseExprStmt();
    }

    parseIf() {
      const t = this.advance();
      this.expect('PUNCT', '(');
      const cond = this.parseExpr();
      this.expect('PUNCT', ')');
      const thenBranch = this.parseStatement();
      let elseBranch = null;
      if (this.at('KEYWORD', 'else')) {
        this.advance();
        elseBranch = this.parseStatement();
      }
      return makeNode('IfStatement', {
        condition: cond,
        thenBranch,
        elseBranch,
        line: t.line,
        col: t.col,
      });
    }
    parseWhile() {
      const t = this.advance();
      this.expect('PUNCT', '(');
      const cond = this.parseExpr();
      this.expect('PUNCT', ')');
      const body = this.parseStatement();
      return makeNode('WhileStatement', { condition: cond, body, line: t.line, col: t.col });
    }
    parseDoWhile() {
      const t = this.advance();
      const body = this.parseStatement();
      this.expect('KEYWORD', 'while');
      this.expect('PUNCT', '(');
      const cond = this.parseExpr();
      this.expect('PUNCT', ')');
      this.expect('PUNCT', ';');
      return makeNode('DoWhileStatement', { condition: cond, body, line: t.line, col: t.col });
    }
    parseFor() {
      const t = this.advance();
      this.expect('PUNCT', '(');
      let init = null;
      if (!this.at('PUNCT', ';')) {
        init = this.isTypeStart()
          ? this.parseDeclarationStmt(true)
          : makeNode('ExprStatement', {
              expr: this.parseExpr(),
              line: this.cur().line,
              col: this.cur().col,
            });
      }
      if (init === null || init.type !== 'Declaration') this.expect('PUNCT', ';');
      let cond = null;
      if (!this.at('PUNCT', ';')) cond = this.parseExpr();
      this.expect('PUNCT', ';');
      let update = null;
      if (!this.at('PUNCT', ')')) update = this.parseExpr();
      this.expect('PUNCT', ')');
      const body = this.parseStatement();
      return makeNode('ForStatement', {
        init,
        condition: cond,
        update,
        body,
        line: t.line,
        col: t.col,
      });
    }
    parseReturn() {
      const t = this.advance();
      let value = null;
      if (!this.at('PUNCT', ';')) value = this.parseExpr();
      this.expect('PUNCT', ';');
      return makeNode('ReturnStatement', { value, line: t.line, col: t.col });
    }
    parseExprStmt() {
      const t = this.cur();
      const e = this.parseExpr();
      this.expect('PUNCT', ';');
      return makeNode('ExprStatement', { expr: e, line: t.line, col: t.col });
    }

    parseDeclarationStmt(_noSemi) {
      const startTok = this.cur();
      const typeSpec = this.parseTypeSpec();
      if (this.at('PUNCT', ';')) {
        this.advance();
        return makeNode('TypeDeclaration', {
          baseType: typeSpec.text,
          members: typeSpec.members,
          line: startTok.line,
          col: startTok.col,
        });
      }
      let pointerDepth = 0;
      while (this.at('OP', '*')) {
        pointerDepth++;
        this.advance();
      }
      const nameTok = this.expect('IDENT');
      const decl = this.parseDeclarationRest(typeSpec, pointerDepth, nameTok, false);
      return decl;
    }

    parseDeclarationRest(typeSpec, pointerDepth, nameTok, isGlobal) {
      const declarators = [];
      let curName = nameTok.value,
        curPtr = pointerDepth,
        curLine = nameTok.line,
        curCol = nameTok.col;
      for (;;) {
        let arraySize = null,
          isArray = false;
        if (this.at('PUNCT', '[')) {
          this.advance();
          isArray = true;
          if (!this.at('PUNCT', ']')) {
            const sizeTok = this.expect('INT_LIT');
            arraySize = parseInt(sizeTok.value, 10);
          }
          this.expect('PUNCT', ']');
        }
        let init = null;
        if (this.at('OP', '=')) {
          this.advance();
          if (this.at('PUNCT', '{')) init = this.parseInitList();
          else init = this.parseAssignment();
        }
        declarators.push({
          name: curName,
          pointerDepth: curPtr,
          isArray,
          arraySize,
          init,
          line: curLine,
          col: curCol,
        });
        if (this.at('PUNCT', ',')) {
          this.advance();
          let p = 0;
          while (this.at('OP', '*')) {
            p++;
            this.advance();
          }
          const nt = this.expect('IDENT');
          curName = nt.value;
          curPtr = p;
          curLine = nt.line;
          curCol = nt.col;
          continue;
        }
        break;
      }
      this.expect('PUNCT', ';');
      return makeNode('Declaration', {
        baseType: typeSpec.text,
        qualifiers: typeSpec.qualifiers,
        declarators,
        isGlobal: !!isGlobal,
        line: typeSpec.line,
        col: typeSpec.col,
      });
    }

    parseInitList() {
      const t = this.expect('PUNCT', '{');
      const elems = [];
      if (!this.at('PUNCT', '}')) {
        elems.push(this.at('PUNCT', '{') ? this.parseInitList() : this.parseAssignment());
        while (this.at('PUNCT', ',')) {
          this.advance();
          if (this.at('PUNCT', '}')) break;
          elems.push(this.at('PUNCT', '{') ? this.parseInitList() : this.parseAssignment());
        }
      }
      this.expect('PUNCT', '}');
      return makeNode('InitList', { elements: elems, line: t.line, col: t.col });
    }

    parseExpr() {
      return this.parseAssignment();
    }

    parseAssignment() {
      const left = this.parseLogicalOr();
      if (this.atAny('OP', ['=', '+=', '-=', '*=', '/=', '%='])) {
        const op = this.advance();
        const right = this.parseAssignment();
        return makeNode('AssignExpr', {
          operator: op.value,
          left,
          right,
          line: op.line,
          col: op.col,
        });
      }
      return left;
    }
    parseLogicalOr() {
      let node = this.parseLogicalAnd();
      while (this.at('OP', '||')) {
        const op = this.advance();
        node = makeNode('BinaryExpr', {
          operator: '||',
          left: node,
          right: this.parseLogicalAnd(),
          line: op.line,
          col: op.col,
        });
      }
      return node;
    }
    parseLogicalAnd() {
      let node = this.parseEquality();
      while (this.at('OP', '&&')) {
        const op = this.advance();
        node = makeNode('BinaryExpr', {
          operator: '&&',
          left: node,
          right: this.parseEquality(),
          line: op.line,
          col: op.col,
        });
      }
      return node;
    }
    parseEquality() {
      let node = this.parseRelational();
      while (this.atAny('OP', ['==', '!='])) {
        const op = this.advance();
        node = makeNode('BinaryExpr', {
          operator: op.value,
          left: node,
          right: this.parseRelational(),
          line: op.line,
          col: op.col,
        });
      }
      return node;
    }
    parseRelational() {
      let node = this.parseAdditive();
      while (this.atAny('OP', ['<', '>', '<=', '>='])) {
        const op = this.advance();
        node = makeNode('BinaryExpr', {
          operator: op.value,
          left: node,
          right: this.parseAdditive(),
          line: op.line,
          col: op.col,
        });
      }
      return node;
    }
    parseAdditive() {
      let node = this.parseMultiplicative();
      while (this.atAny('OP', ['+', '-'])) {
        const op = this.advance();
        node = makeNode('BinaryExpr', {
          operator: op.value,
          left: node,
          right: this.parseMultiplicative(),
          line: op.line,
          col: op.col,
        });
      }
      return node;
    }
    parseMultiplicative() {
      let node = this.parseUnary();
      while (this.atAny('OP', ['*', '/', '%'])) {
        const op = this.advance();
        node = makeNode('BinaryExpr', {
          operator: op.value,
          left: node,
          right: this.parseUnary(),
          line: op.line,
          col: op.col,
        });
      }
      return node;
    }
    parseUnary() {
      if (this.atAny('OP', ['-', '!', '&', '*', '~'])) {
        const op = this.advance();
        return makeNode('UnaryExpr', {
          operator: op.value,
          operand: this.parseUnary(),
          prefix: true,
          line: op.line,
          col: op.col,
        });
      }
      if (this.atAny('OP', ['++', '--'])) {
        const op = this.advance();
        return makeNode('UpdateExpr', {
          operator: op.value,
          operand: this.parseUnary(),
          prefix: true,
          line: op.line,
          col: op.col,
        });
      }
      return this.parsePostfix();
    }
    parsePostfix() {
      let node = this.parsePrimary();
      for (;;) {
        if (this.at('PUNCT', '[')) {
          const t = this.advance();
          const idx = this.parseExpr();
          this.expect('PUNCT', ']');
          node = makeNode('IndexExpr', { array: node, index: idx, line: t.line, col: t.col });
        } else if (this.at('PUNCT', '(')) {
          const t = this.advance();
          const args = [];
          if (!this.at('PUNCT', ')')) {
            args.push(this.parseAssignment());
            while (this.at('PUNCT', ',')) {
              this.advance();
              args.push(this.parseAssignment());
            }
          }
          this.expect('PUNCT', ')');
          node = makeNode('CallExpr', { callee: node, args, line: t.line, col: t.col });
        } else if (this.at('PUNCT', '.') || this.at('OP', '->')) {
          const t = this.advance();
          const member = this.expect('IDENT');
          node = makeNode('MemberExpr', {
            object: node,
            property: member.value,
            arrow: t.value === '->',
            line: t.line,
            col: t.col,
          });
        } else if (this.atAny('OP', ['++', '--'])) {
          const t = this.advance();
          node = makeNode('UpdateExpr', {
            operator: t.value,
            operand: node,
            prefix: false,
            line: t.line,
            col: t.col,
          });
        } else break;
      }
      return node;
    }
    parsePrimary() {
      const t = this.cur();
      if (t.type === 'IDENT') {
        this.advance();
        return makeNode('Identifier', { name: t.value, line: t.line, col: t.col });
      }
      if (t.type === 'INT_LIT') {
        this.advance();
        return makeNode('IntLiteral', {
          value: parseInt(t.value, 10),
          raw: t.value,
          line: t.line,
          col: t.col,
        });
      }
      if (t.type === 'FLOAT_LIT') {
        this.advance();
        return makeNode('FloatLiteral', {
          value: parseFloat(t.value),
          raw: t.value,
          line: t.line,
          col: t.col,
        });
      }
      if (t.type === 'CHAR_LIT') {
        this.advance();
        return makeNode('CharLiteral', { value: t.value, line: t.line, col: t.col });
      }
      if (t.type === 'STRING') {
        this.advance();
        return makeNode('StringLiteral', { value: t.value, line: t.line, col: t.col });
      }
      if (t.type === 'PUNCT' && t.value === '(') {
        this.advance();
        const e = this.parseExpr();
        this.expect('PUNCT', ')');
        return e;
      }
      throw new ParseError(
        `Unexpected token '${t.value !== null ? t.value : t.type}'`,
        t.line,
        t.col
      );
    }
  }

  /* ------------------------------------------------------------
   3. SEMANTIC ANALYSIS
   ------------------------------------------------------------ */
  class SymbolTable {
    constructor(name, parent) {
      this.name = name;
      this.parent = parent;
      this.symbols = new Map();
      this.children = [];
      if (parent) parent.children.push(this);
    }
    define(name, info) {
      this.symbols.set(name, info);
    }
    resolveLocal(name) {
      return this.symbols.get(name);
    }
    resolve(name) {
      let s = this;
      while (s) {
        if (s.symbols.has(name)) return s.symbols.get(name);
        s = s.parent;
      }
      return null;
    }
  }

  const TYPE_RANK = { char: 1, int: 2, unsigned: 2, short: 1, long: 3, float: 4, double: 5 };
  function baseTypeOf(t) {
    if (!t) return 'int';
    const parts = t.split(' ').filter(Boolean);
    for (const p of ['double', 'float', 'char', 'long', 'int', 'short'])
      if (parts.includes(p)) return p;
    return t;
  }

  class Semantic {
    constructor(ast) {
      this.ast = ast;
      this.errors = [];
      this.warnings = [];
      this.global = new SymbolTable('global', null);
      this.conversions = []; // {from,to,node,line}
      this.currentFn = null;
      this.loopDepth = 0;
    }

    error(message, line, col) {
      this.errors.push({ phase: 'semantic', message, line, column: col, severity: 'error' });
    }

    analyze() {
      // pass 1: register all function signatures + globals for forward refs
      for (const item of this.ast.children) {
        if (item.type === 'FunctionDefinition' || item.type === 'FunctionDeclaration') {
          if (this.global.resolveLocal(item.name)) {
            this.error(`Function '${item.name}' is already declared`, item.line, item.col);
          } else {
            this.global.define(item.name, {
              kind: 'function',
              type: item.returnType,
              pointerDepth: item.pointerDepth || 0,
              params: item.params,
              defined: item.type === 'FunctionDefinition',
            });
          }
        } else if (item.type === 'Declaration') {
          this.declareVars(item, this.global, true);
        }
      }
      // pass 2: analyze function bodies
      for (const item of this.ast.children) {
        if (item.type === 'FunctionDefinition') this.analyzeFunction(item);
      }
      return {
        errors: this.errors,
        warnings: this.warnings,
        globalScope: this.global,
        conversions: this.conversions,
      };
    }

    declareVars(decl, scope, isGlobal) {
      for (const d of decl.declarators) {
        if (scope.resolveLocal(d.name)) {
          this.error(`Variable '${d.name}' is already declared in this scope`, d.line, d.col);
          continue;
        }
        scope.define(d.name, {
          kind: 'variable',
          type: decl.baseType,
          pointerDepth: d.pointerDepth,
          isArray: d.isArray,
          arraySize: d.arraySize,
          isGlobal,
        });
        if (d.init) this.checkInitializer(d, decl, scope);
      }
    }

    checkInitializer(d, decl, scope) {
      if (d.init.type === 'InitList') {
        for (const el of d.init.elements) this.inferExprType(el, scope);
        return;
      }
      const initType = this.inferExprType(d.init, scope);
      const targetType = decl.baseType;
      if (initType && this.needsConversion(initType, targetType)) {
        this.conversions.push({
          variable: d.name,
          from: initType,
          to: targetType,
          line: d.init.line,
          col: d.init.col,
        });
      }
    }

    needsConversion(from, to) {
      const f = baseTypeOf(from),
        t = baseTypeOf(to);
      if (f === t) return false;
      if (!TYPE_RANK[f] || !TYPE_RANK[t]) return false;
      return true;
    }

    analyzeFunction(fn) {
      const scope = new SymbolTable(fn.name, this.global);
      this.currentFn = fn;
      for (const p of fn.params) {
        if (!p.name) continue;
        if (scope.resolveLocal(p.name)) {
          this.error(`Parameter '${p.name}' already declared`, fn.line, fn.col);
          continue;
        }
        scope.define(p.name, {
          kind: 'parameter',
          type: p.type,
          pointerDepth: p.pointerDepth,
          isArray: p.isArray,
        });
      }
      this.analyzeStmt(fn.body, scope);
      this.currentFn = null;
    }

    analyzeStmt(node, scope) {
      switch (node.type) {
        case 'CompoundStatement': {
          const inner = new SymbolTable('block', scope);
          node.scope = inner;
          for (const s of node.children) this.analyzeStmt(s, inner);
          break;
        }
        case 'Declaration':
          this.declareVars(node, scope, false);
          break;
        case 'ExprStatement':
          this.inferExprType(node.expr, scope);
          break;
        case 'IfStatement':
          this.inferExprType(node.condition, scope);
          this.analyzeStmt(node.thenBranch, scope);
          if (node.elseBranch) this.analyzeStmt(node.elseBranch, scope);
          break;
        case 'WhileStatement':
          this.inferExprType(node.condition, scope);
          this.loopDepth++;
          this.analyzeStmt(node.body, scope);
          this.loopDepth--;
          break;
        case 'DoWhileStatement':
          this.loopDepth++;
          this.analyzeStmt(node.body, scope);
          this.loopDepth--;
          this.inferExprType(node.condition, scope);
          break;
        case 'ForStatement': {
          const inner = new SymbolTable('for', scope);
          node.scope = inner;
          if (node.init) this.analyzeStmt(node.init, inner);
          if (node.condition) this.inferExprType(node.condition, inner);
          if (node.update) this.inferExprType(node.update, inner);
          this.loopDepth++;
          this.analyzeStmt(node.body, inner);
          this.loopDepth--;
          break;
        }
        case 'ReturnStatement': {
          const rt = node.value ? this.inferExprType(node.value, scope) : 'void';
          if (this.currentFn && rt && this.needsConversion(rt, this.currentFn.returnType)) {
            this.conversions.push({
              variable: '<return>',
              from: rt,
              to: this.currentFn.returnType,
              line: node.line,
              col: node.col,
            });
          }
          break;
        }
        case 'BreakStatement':
          if (this.loopDepth === 0)
            this.error("'break' statement not within a loop", node.line, node.col);
          break;
        case 'ContinueStatement':
          if (this.loopDepth === 0)
            this.error("'continue' statement not within a loop", node.line, node.col);
          break;
        case 'EmptyStatement':
          break;
        default:
          this.inferExprType(node, scope);
      }
    }

    inferExprType(node, scope) {
      if (!node) return null;
      switch (node.type) {
        case 'IntLiteral':
          node.exprType = 'int';
          return 'int';
        case 'FloatLiteral':
          node.exprType = 'float';
          return 'float';
        case 'CharLiteral':
          node.exprType = 'char';
          return 'char';
        case 'StringLiteral':
          node.exprType = 'char*';
          return 'char*';
        case 'Identifier': {
          const sym = scope.resolve(node.name);
          if (!sym) {
            this.error(`Variable '${node.name}' is not declared`, node.line, node.col);
            node.exprType = 'int';
            return 'int';
          }
          node.exprType = sym.type + '*'.repeat(sym.pointerDepth || 0);
          node.symbol = sym;
          return sym.type;
        }
        case 'AssignExpr': {
          const rt = this.inferExprType(node.right, scope);
          const lt = this.inferExprType(node.left, scope);
          if (node.left.type === 'Identifier' && !scope.resolve(node.left.name)) {
            // already reported by inferExprType on left
          }
          if (rt && lt && this.needsConversion(rt, lt)) {
            this.conversions.push({
              variable: node.left.type === 'Identifier' ? node.left.name : '<expr>',
              from: rt,
              to: lt,
              line: node.right.line,
              col: node.right.col,
            });
          }
          node.exprType = lt;
          return lt;
        }
        case 'BinaryExpr': {
          const lt = this.inferExprType(node.left, scope);
          const rt = this.inferExprType(node.right, scope);
          if (['<', '>', '<=', '>=', '==', '!=', '&&', '||'].includes(node.operator)) {
            node.exprType = 'int';
            return 'int';
          }
          const lb = baseTypeOf(lt),
            rb = baseTypeOf(rt);
          const result = (TYPE_RANK[lb] || 0) >= (TYPE_RANK[rb] || 0) ? lb : rb;
          if (lb !== rb && TYPE_RANK[lb] && TYPE_RANK[rb]) {
            const weaker = TYPE_RANK[lb] < TYPE_RANK[rb] ? 'left' : 'right';
            this.conversions.push({
              variable: `<${weaker} operand of '${node.operator}'>`,
              from: weaker === 'left' ? lt : rt,
              to: result,
              line: node.line,
              col: node.col,
            });
          }
          node.exprType = result;
          return result;
        }
        case 'UnaryExpr': {
          const t = this.inferExprType(node.operand, scope);
          if (node.operator === '&') {
            node.exprType = (t || 'int') + '*';
            return node.exprType;
          }
          if (node.operator === '*') {
            node.exprType = (t || 'int').replace(/\*$/, '');
            return node.exprType;
          }
          if (node.operator === '!') {
            node.exprType = 'int';
            return 'int';
          }
          node.exprType = t;
          return t;
        }
        case 'UpdateExpr': {
          const t = this.inferExprType(node.operand, scope);
          node.exprType = t;
          return t;
        }
        case 'IndexExpr': {
          const at = this.inferExprType(node.array, scope);
          this.inferExprType(node.index, scope);
          node.exprType = (at || 'int').replace(/\*$/, '');
          return node.exprType;
        }
        case 'MemberExpr': {
          this.inferExprType(node.object, scope);
          node.exprType = 'int';
          return 'int';
        }
        case 'CallExpr': {
          const name = node.callee.type === 'Identifier' ? node.callee.name : null;
          for (const a of node.args) this.inferExprType(a, scope);
          if (name) {
            const sym = this.global.resolve(name);
            const KNOWN_LIB = new Set([
              'printf',
              'scanf',
              'malloc',
              'free',
              'strlen',
              'strcpy',
              'strcmp',
              'sqrt',
              'pow',
              'abs',
              'puts',
              'gets',
            ]);
            if (!sym && !KNOWN_LIB.has(name)) {
              this.error(`Implicit declaration of function '${name}'`, node.line, node.col);
            } else if (sym && sym.kind === 'function') {
              if (sym.params.length > 0 && node.args.length !== sym.params.length) {
                this.error(
                  `Function '${name}' expects ${sym.params.length} argument(s) but ${node.args.length} given`,
                  node.line,
                  node.col
                );
              }
            }
            node.exprType = sym && sym.kind === 'function' ? sym.type : 'int';
          } else node.exprType = 'int';
          return node.exprType;
        }
        default:
          return null;
      }
    }
  }

  /* ------------------------------------------------------------
   4. INTERMEDIATE CODE GENERATION (Three-Address Code)
   ------------------------------------------------------------ */
  class IRGen {
    constructor() {
      this.code = [];
      this.tempCount = 0;
      this.labelCount = 0;
    }
    newTemp() {
      return `t${++this.tempCount}`;
    }
    newLabel() {
      return `L${++this.labelCount}`;
    }
    emit(op, arg1, arg2, result, extra) {
      this.code.push({
        index: this.code.length,
        op,
        arg1: arg1 ?? null,
        arg2: arg2 ?? null,
        result: result ?? null,
        ...extra,
      });
    }

    genProgram(ast) {
      for (const item of ast.children) {
        if (item.type === 'FunctionDefinition') this.genFunction(item);
      }
      return this.code;
    }

    genFunction(fn) {
      this.emit('FUNC_BEGIN', fn.name, null, null, {
        paramNames: fn.params.map(p => p.name).filter(Boolean),
      });
      this.genStmt(fn.body);
      this.emit('FUNC_END', fn.name, null, null, {});
    }

    genStmt(node) {
      switch (node.type) {
        case 'CompoundStatement':
          for (const s of node.children) this.genStmt(s);
          break;
        case 'Declaration':
          for (const d of node.declarators) {
            if (d.init && d.init.type !== 'InitList') {
              const v = this.genExpr(d.init);
              this.emit('ASSIGN', v, null, d.name);
            } else if (d.init && d.init.type === 'InitList') {
              d.init.elements.forEach((el, idx) => {
                const v = this.genExpr(el);
                this.emit('ARR_STORE', v, String(idx), d.name);
              });
            }
          }
          break;
        case 'ExprStatement':
          this.genExpr(node.expr);
          break;
        case 'IfStatement': {
          const c = this.genExpr(node.condition);
          const Lfalse = this.newLabel();
          this.emit('IF_FALSE', c, null, Lfalse);
          this.genStmt(node.thenBranch);
          if (node.elseBranch) {
            const Lend = this.newLabel();
            this.emit('GOTO', null, null, Lend);
            this.emit('LABEL', null, null, Lfalse);
            this.genStmt(node.elseBranch);
            this.emit('LABEL', null, null, Lend);
          } else {
            this.emit('LABEL', null, null, Lfalse);
          }
          break;
        }
        case 'WhileStatement': {
          const Lstart = this.newLabel(),
            Lend = this.newLabel();
          const prevBreak = this.breakLabel,
            prevCont = this.continueLabel;
          this.breakLabel = Lend;
          this.continueLabel = Lstart;
          this.emit('LABEL', null, null, Lstart);
          const c = this.genExpr(node.condition);
          this.emit('IF_FALSE', c, null, Lend);
          this.genStmt(node.body);
          this.emit('GOTO', null, null, Lstart);
          this.emit('LABEL', null, null, Lend);
          this.breakLabel = prevBreak;
          this.continueLabel = prevCont;
          break;
        }
        case 'DoWhileStatement': {
          const Lstart = this.newLabel(),
            Lend = this.newLabel(),
            Lcont = this.newLabel();
          const prevBreak = this.breakLabel,
            prevCont = this.continueLabel;
          this.breakLabel = Lend;
          this.continueLabel = Lcont;
          this.emit('LABEL', null, null, Lstart);
          this.genStmt(node.body);
          this.emit('LABEL', null, null, Lcont);
          const c = this.genExpr(node.condition);
          this.emit('IF_TRUE', c, null, Lstart);
          this.emit('LABEL', null, null, Lend);
          this.breakLabel = prevBreak;
          this.continueLabel = prevCont;
          break;
        }
        case 'ForStatement': {
          if (node.init)
            this.genStmt(
              node.init.type === 'Declaration'
                ? node.init
                : { type: 'ExprStatement', expr: node.init.expr }
            );
          const Lstart = this.newLabel(),
            Lend = this.newLabel(),
            Lcont = this.newLabel();
          const prevBreak = this.breakLabel,
            prevCont = this.continueLabel;
          this.breakLabel = Lend;
          this.continueLabel = Lcont;
          this.emit('LABEL', null, null, Lstart);
          if (node.condition) {
            const c = this.genExpr(node.condition);
            this.emit('IF_FALSE', c, null, Lend);
          }
          this.genStmt(node.body);
          this.emit('LABEL', null, null, Lcont);
          if (node.update) this.genExpr(node.update);
          this.emit('GOTO', null, null, Lstart);
          this.emit('LABEL', null, null, Lend);
          this.breakLabel = prevBreak;
          this.continueLabel = prevCont;
          break;
        }
        case 'ReturnStatement': {
          const v = node.value ? this.genExpr(node.value) : null;
          this.emit('RETURN', v, null, null);
          break;
        }
        case 'BreakStatement':
          this.emit('GOTO', null, null, this.breakLabel);
          break;
        case 'ContinueStatement':
          this.emit('GOTO', null, null, this.continueLabel);
          break;
        case 'EmptyStatement':
          break;
      }
    }

    genExpr(node) {
      switch (node.type) {
        case 'IntLiteral':
          return String(node.value);
        case 'FloatLiteral':
          return String(node.value);
        case 'CharLiteral':
          return `'${node.value}'`;
        case 'StringLiteral':
          return `"${node.value}"`;
        case 'Identifier':
          return node.name;
        case 'AssignExpr': {
          let rhs;
          if (node.operator === '=') rhs = this.genExpr(node.right);
          else {
            const op = node.operator[0];
            const rv = this.genExpr(node.right);
            const t = this.newTemp();
            this.emit(opName(op), this.lvalStr(node.left), rv, t);
            rhs = t;
          }
          if (node.left.type === 'Identifier') {
            this.emit('ASSIGN', rhs, null, node.left.name);
            return node.left.name;
          } else if (node.left.type === 'IndexExpr') {
            const idx = this.genExpr(node.left.index);
            this.emit('ARR_STORE', rhs, idx, this.baseName(node.left.array));
            return rhs;
          } else if (node.left.type === 'UnaryExpr' && node.left.operator === '*') {
            const ptr = this.genExpr(node.left.operand);
            this.emit('PTR_STORE', rhs, null, ptr);
            return rhs;
          }
          return rhs;
        }
        case 'BinaryExpr': {
          const l = this.genExpr(node.left);
          const r = this.genExpr(node.right);
          const t = this.newTemp();
          this.emit(opName(node.operator), l, r, t);
          return t;
        }
        case 'UnaryExpr': {
          if (node.operator === '&') {
            const t = this.newTemp();
            this.emit('ADDR_OF', this.baseName(node.operand), null, t);
            return t;
          }
          if (node.operator === '*') {
            const p = this.genExpr(node.operand);
            const t = this.newTemp();
            this.emit('PTR_LOAD', p, null, t);
            return t;
          }
          const v = this.genExpr(node.operand);
          const t = this.newTemp();
          this.emit(
            node.operator === '-' ? 'NEG' : node.operator === '!' ? 'NOT' : 'BNOT',
            v,
            null,
            t
          );
          return t;
        }
        case 'UpdateExpr': {
          const name = this.baseName(node.operand);
          const t = this.newTemp();
          if (node.prefix) {
            this.emit(node.operator === '++' ? 'ADD' : 'SUB', name, '1', name);
            return name;
          } else {
            this.emit('ASSIGN', name, null, t);
            this.emit(node.operator === '++' ? 'ADD' : 'SUB', name, '1', name);
            return t;
          }
        }
        case 'IndexExpr': {
          const idx = this.genExpr(node.index);
          const t = this.newTemp();
          this.emit('ARR_LOAD', this.baseName(node.array), idx, t);
          return t;
        }
        case 'MemberExpr': {
          const obj = this.genExpr(node.object);
          const t = this.newTemp();
          this.emit('MEMBER_LOAD', obj, node.property, t);
          return t;
        }
        case 'CallExpr': {
          const argTemps = node.args.map(a => this.genExpr(a));
          for (const a of argTemps) this.emit('PARAM', a, null, null);
          const name = node.callee.type === 'Identifier' ? node.callee.name : '?';
          const t = this.newTemp();
          this.emit('CALL', name, String(argTemps.length), t);
          return t;
        }
        default:
          return '?';
      }
    }
    lvalStr(node) {
      return node.type === 'Identifier' ? node.name : this.genExpr(node);
    }
    baseName(node) {
      if (node.type === 'Identifier') return node.name;
      return this.genExpr(node);
    }
  }
  function opName(op) {
    return (
      {
        '+': 'ADD',
        '-': 'SUB',
        '*': 'MUL',
        '/': 'DIV',
        '%': 'MOD',
        '<': 'LT',
        '>': 'GT',
        '<=': 'LE',
        '>=': 'GE',
        '==': 'EQ',
        '!=': 'NE',
        '&&': 'AND',
        '||': 'OR',
      }[op] || op
    );
  }

  /* ------------------------------------------------------------
   5. CODE OPTIMIZATION
   ------------------------------------------------------------ */
  function isNumeric(s) {
    return s !== null && /^-?\d+(\.\d+)?$/.test(s);
  }
  const ARITH = {
    ADD: (a, b) => a + b,
    SUB: (a, b) => a - b,
    MUL: (a, b) => a * b,
    DIV: (a, b) => (b === 0 ? null : a / b),
    MOD: (a, b) => (b === 0 ? null : a % b),
  };
  const CMP = {
    LT: (a, b) => a < b,
    GT: (a, b) => a > b,
    LE: (a, b) => a <= b,
    GE: (a, b) => a >= b,
    EQ: (a, b) => a === b,
    NE: (a, b) => a !== b,
  };

  function optimize(irCode) {
    const stats = {
      constantFolding: 0,
      constantPropagation: 0,
      copyPropagation: 0,
      deadCodeEliminated: 0,
      commonSubexpr: 0,
      algebraicSimplified: 0,
      temporariesRemoved: 0,
    };
    const log = [];
    let code = irCode.map(ins => ({ ...ins }));

    // ---- Pass 1: Constant folding ----
    for (const ins of code) {
      if (ARITH[ins.op] && isNumeric(ins.arg1) && isNumeric(ins.arg2)) {
        const a = parseFloat(ins.arg1),
          b = parseFloat(ins.arg2);
        const r = ARITH[ins.op](a, b);
        if (r !== null) {
          const before = `${ins.result} = ${ins.arg1} ${symbolOf(ins.op)} ${ins.arg2}`;
          ins.op = 'ASSIGN';
          ins.arg1 = String(r);
          ins.arg2 = null;
          stats.constantFolding++;
          log.push({ pass: 'Constant Folding', before, after: `${ins.result} = ${r}` });
        }
      } else if (CMP[ins.op] && isNumeric(ins.arg1) && isNumeric(ins.arg2)) {
        const r = CMP[ins.op](parseFloat(ins.arg1), parseFloat(ins.arg2)) ? 1 : 0;
        const before = `${ins.result} = ${ins.arg1} ${symbolOf(ins.op)} ${ins.arg2}`;
        ins.op = 'ASSIGN';
        ins.arg1 = String(r);
        ins.arg2 = null;
        stats.constantFolding++;
        log.push({ pass: 'Constant Folding', before, after: `${ins.result} = ${r}` });
      }
    }

    // ---- Pass 2: Algebraic simplification ----
    for (const ins of code) {
      if (ins.op === 'ADD' && ins.arg2 === '0') {
        const before = fmt(ins);
        ins.op = 'ASSIGN';
        ins.arg2 = null;
        stats.algebraicSimplified++;
        log.push({ pass: 'Algebraic Simplification', before, after: fmt(ins) });
      } else if (ins.op === 'ADD' && ins.arg1 === '0') {
        const before = fmt(ins);
        ins.op = 'ASSIGN';
        ins.arg1 = ins.arg2;
        ins.arg2 = null;
        stats.algebraicSimplified++;
        log.push({ pass: 'Algebraic Simplification', before, after: fmt(ins) });
      } else if (ins.op === 'SUB' && ins.arg2 === '0') {
        const before = fmt(ins);
        ins.op = 'ASSIGN';
        ins.arg2 = null;
        stats.algebraicSimplified++;
        log.push({ pass: 'Algebraic Simplification', before, after: fmt(ins) });
      } else if (ins.op === 'MUL' && ins.arg2 === '1') {
        const before = fmt(ins);
        ins.op = 'ASSIGN';
        ins.arg2 = null;
        stats.algebraicSimplified++;
        log.push({ pass: 'Algebraic Simplification', before, after: fmt(ins) });
      } else if (ins.op === 'MUL' && ins.arg1 === '1') {
        const before = fmt(ins);
        ins.op = 'ASSIGN';
        ins.arg1 = ins.arg2;
        ins.arg2 = null;
        stats.algebraicSimplified++;
        log.push({ pass: 'Algebraic Simplification', before, after: fmt(ins) });
      } else if (ins.op === 'MUL' && (ins.arg1 === '0' || ins.arg2 === '0')) {
        const before = fmt(ins);
        ins.op = 'ASSIGN';
        ins.arg1 = '0';
        ins.arg2 = null;
        stats.algebraicSimplified++;
        log.push({ pass: 'Algebraic Simplification', before, after: fmt(ins) });
      }
    }

    // ---- Pass 3: Constant propagation ----
    // NAME_ARG1 ops keep arg1 as a variable/array NAME (an lvalue reference),
    // not a value use, so it must never be replaced by a propagated constant.
    const NAME_ARG1 = new Set(['ADDR_OF', 'ARR_LOAD', 'ARR_STORE', 'MEMBER_LOAD']);
    {
      const constVal = new Map();
      for (const ins of code) {
        if (ins.op === 'LABEL') {
          constVal.clear();
          continue;
        }
        let changed = false;
        if (!NAME_ARG1.has(ins.op) && ins.arg1 && constVal.has(ins.arg1) && !isNumeric(ins.arg1)) {
          const before = fmt(ins);
          ins.arg1 = constVal.get(ins.arg1);
          changed = true;
          log.push({ pass: 'Constant Propagation', before, after: fmt(ins) });
        }
        if (ins.arg2 && constVal.has(ins.arg2) && !isNumeric(ins.arg2)) {
          const before = fmt(ins);
          ins.arg2 = constVal.get(ins.arg2);
          changed = true;
          if (!log.length || log[log.length - 1].after !== fmt(ins))
            log.push({ pass: 'Constant Propagation', before, after: fmt(ins) });
        }
        if (changed) stats.constantPropagation++;
        if (ins.op === 'ASSIGN' && ins.result && isNumeric(ins.arg1))
          constVal.set(ins.result, ins.arg1);
        else if (ins.result) constVal.delete(ins.result);
      }
    }
    // re-fold after propagation
    for (const ins of code) {
      if (ARITH[ins.op] && isNumeric(ins.arg1) && isNumeric(ins.arg2)) {
        const r = ARITH[ins.op](parseFloat(ins.arg1), parseFloat(ins.arg2));
        if (r !== null) {
          const before = fmt(ins);
          ins.op = 'ASSIGN';
          ins.arg1 = String(r);
          ins.arg2 = null;
          stats.constantFolding++;
          log.push({ pass: 'Constant Folding', before, after: fmt(ins) });
        }
      }
    }

    // ---- Pass 4: Copy propagation ----
    {
      const copyOf = new Map();
      for (const ins of code) {
        if (ins.op === 'LABEL') {
          copyOf.clear();
          continue;
        }
        let changed = false;
        let before = null;
        if (!NAME_ARG1.has(ins.op) && ins.arg1 && copyOf.has(ins.arg1)) {
          before = fmt(ins);
          ins.arg1 = copyOf.get(ins.arg1);
          changed = true;
        }
        if (ins.arg2 && copyOf.has(ins.arg2)) {
          before = fmt(ins);
          ins.arg2 = copyOf.get(ins.arg2);
          changed = true;
        }
        if (changed) {
          stats.copyPropagation++;
          log.push({ pass: 'Copy Propagation', before, after: fmt(ins) });
        }
        if (
          ins.op === 'ASSIGN' &&
          ins.result &&
          ins.arg1 &&
          !isNumeric(ins.arg1) &&
          /^t\d+$/.test(ins.result) === false
        ) {
          // only propagate simple var-to-var copies conservatively for temps
        }
        if (ins.op === 'ASSIGN' && ins.result && ins.arg1)
          copyOf.set(ins.result, copyOf.get(ins.arg1) || ins.arg1);
        else if (ins.result) copyOf.delete(ins.result);
      }
    }

    // ---- Pass 5: Common subexpression elimination (within basic blocks) ----
    {
      let seen = new Map();
      const isPure = op =>
        ['ADD', 'SUB', 'MUL', 'DIV', 'MOD', 'LT', 'GT', 'LE', 'GE', 'EQ', 'NE'].includes(op);
      for (const ins of code) {
        if (
          ['LABEL', 'GOTO', 'IF_FALSE', 'IF_TRUE', 'CALL', 'FUNC_BEGIN', 'FUNC_END'].includes(
            ins.op
          )
        ) {
          seen = new Map();
          continue;
        }
        if (isPure(ins.op)) {
          const key = `${ins.op}|${ins.arg1}|${ins.arg2}`;
          if (seen.has(key)) {
            const before = fmt(ins);
            ins.op = 'ASSIGN';
            ins.arg1 = seen.get(key);
            ins.arg2 = null;
            stats.commonSubexpr++;
            log.push({ pass: 'Common Subexpression Elimination', before, after: fmt(ins) });
          } else {
            seen.set(key, ins.result);
          }
        }
        if (ins.result && !isPure(ins.op)) {
          for (const k of Array.from(seen.keys()))
            if (
              k.includes(`|${ins.result}|`) ||
              k.endsWith(`|${ins.result}`) ||
              k.includes(`|${ins.result}|`)
            )
              seen.delete(k);
        }
      }
    }

    // ---- Pass 6: Dead code elimination (unused temps, self-assign) ----
    {
      const used = new Set();
      for (const ins of code) {
        if (ins.arg1 && /^t\d+$/.test(ins.arg1)) used.add(ins.arg1);
        if (ins.arg2 && /^t\d+$/.test(ins.arg2)) used.add(ins.arg2);
        if (ins.op === 'RETURN' && ins.arg1) used.add(ins.arg1);
        if (ins.op === 'PARAM' && ins.arg1) used.add(ins.arg1);
      }
      const kept = [];
      for (const ins of code) {
        if (ins.op === 'ASSIGN' && ins.result === ins.arg1) {
          stats.deadCodeEliminated++;
          log.push({
            pass: 'Dead Code Elimination',
            before: fmt(ins),
            after: '(removed: self-assignment)',
          });
          continue;
        }
        if (
          ins.result &&
          /^t\d+$/.test(ins.result) &&
          !used.has(ins.result) &&
          !['CALL'].includes(ins.op)
        ) {
          stats.deadCodeEliminated++;
          log.push({
            pass: 'Dead Code Elimination',
            before: fmt(ins),
            after: '(removed: unused temporary)',
          });
          continue;
        }
        kept.push(ins);
      }
      code = kept;
    }

    code = code.map((ins, idx) => ({ ...ins, index: idx }));
    const totalOptimizations = Object.values(stats).reduce((a, b) => a + b, 0);
    return { optimized: code, stats, log, totalOptimizations };
  }

  function symbolOf(op) {
    return (
      {
        ADD: '+',
        SUB: '-',
        MUL: '*',
        DIV: '/',
        MOD: '%',
        LT: '<',
        GT: '>',
        LE: '<=',
        GE: '>=',
        EQ: '==',
        NE: '!=',
        AND: '&&',
        OR: '||',
      }[op] || op
    );
  }
  function fmt(ins) {
    if (ins.op === 'ASSIGN') return `${ins.result} = ${ins.arg1}`;
    if (ins.op === 'LABEL') return `LABEL ${ins.result}`;
    if (ins.op === 'GOTO') return `GOTO ${ins.result}`;
    if (ins.op === 'IF_FALSE') return `IF_FALSE ${ins.arg1} GOTO ${ins.result}`;
    if (ins.op === 'IF_TRUE') return `IF_TRUE ${ins.arg1} GOTO ${ins.result}`;
    if (ins.op === 'RETURN') return `RETURN ${ins.arg1 ?? ''}`;
    if (ins.arg2 !== null && ins.arg2 !== undefined)
      return `${ins.result} = ${ins.arg1} ${symbolOf(ins.op)} ${ins.arg2}`;
    if (ins.arg1 !== null) return `${ins.op} ${ins.arg1}${ins.result ? ' -> ' + ins.result : ''}`;
    return `${ins.op}`;
  }

  /* ------------------------------------------------------------
   6. TARGET CODE GENERATION
   ------------------------------------------------------------ */
  function genTarget(irCode, symbolTypes) {
    const asm = [];
    let regCount = 0;
    function newReg() {
      return `R${++regCount}`;
    }
    function isFloatVal(name) {
      if (isNumeric(name)) return name.includes('.');
      const t = symbolTypes.get(name);
      return t === 'float' || t === 'double';
    }
    function loadOperand(val) {
      if (val === null || val === undefined) return null;
      const f = isFloatVal(val);
      const r = newReg();
      if (isNumeric(val)) asm.push({ op: f ? 'LDF' : 'LD', args: [r, val] });
      else asm.push({ op: f ? 'LDF' : 'LD', args: [r, val] });
      return r;
    }

    for (const ins of irCode) {
      switch (ins.op) {
        case 'FUNC_BEGIN':
          asm.push({ op: '; ---', args: [`function ${ins.arg1}`] });
          break;
        case 'FUNC_END':
          asm.push({ op: '; ---', args: [`end ${ins.arg1}`] });
          break;
        case 'ASSIGN': {
          const r = loadOperand(ins.arg1);
          const f = isFloatVal(ins.arg1) || isFloatVal(ins.result);
          asm.push({ op: f ? 'STF' : 'ST', args: [ins.result, r] });
          break;
        }
        case 'ADD':
        case 'SUB':
        case 'MUL':
        case 'DIV':
        case 'MOD': {
          const r1 = loadOperand(ins.arg1);
          const r2 = loadOperand(ins.arg2);
          const rd = newReg();
          const f = isFloatVal(ins.arg1) || isFloatVal(ins.arg2);
          const map = {
            ADD: f ? 'ADDF' : 'ADD',
            SUB: f ? 'SUBF' : 'SUB',
            MUL: f ? 'MULF' : 'MUL',
            DIV: f ? 'DIVF' : 'DIV',
            MOD: 'MOD',
          };
          asm.push({ op: map[ins.op], args: [rd, r1, r2] });
          asm.push({ op: f ? 'STF' : 'ST', args: [ins.result, rd] });
          break;
        }
        case 'LT':
        case 'GT':
        case 'LE':
        case 'GE':
        case 'EQ':
        case 'NE': {
          const r1 = loadOperand(ins.arg1);
          const r2 = loadOperand(ins.arg2);
          const rd = newReg();
          asm.push({ op: 'CMP', args: [rd, r1, r2, symbolOf(ins.op)] });
          asm.push({ op: 'ST', args: [ins.result, rd] });
          break;
        }
        case 'NEG': {
          const r1 = loadOperand(ins.arg1);
          const rd = newReg();
          asm.push({ op: 'NEG', args: [rd, r1] });
          asm.push({ op: 'ST', args: [ins.result, rd] });
          break;
        }
        case 'NOT':
        case 'BNOT': {
          const r1 = loadOperand(ins.arg1);
          const rd = newReg();
          asm.push({ op: 'NOT', args: [rd, r1] });
          asm.push({ op: 'ST', args: [ins.result, rd] });
          break;
        }
        case 'LABEL':
          asm.push({ op: 'LABEL', args: [ins.result] });
          break;
        case 'GOTO':
          asm.push({ op: 'JMP', args: [ins.result] });
          break;
        case 'IF_FALSE': {
          const r = loadOperand(ins.arg1);
          asm.push({ op: 'JZ', args: [r, ins.result] });
          break;
        }
        case 'IF_TRUE': {
          const r = loadOperand(ins.arg1);
          asm.push({ op: 'JNZ', args: [r, ins.result] });
          break;
        }
        case 'PARAM': {
          const r = loadOperand(ins.arg1);
          asm.push({ op: 'PARAM', args: [r] });
          break;
        }
        case 'CALL': {
          const rd = newReg();
          asm.push({ op: 'CALL', args: [ins.arg1, ins.arg2, rd] });
          if (ins.result) asm.push({ op: 'ST', args: [ins.result, rd] });
          break;
        }
        case 'RETURN': {
          if (ins.arg1) {
            const r = loadOperand(ins.arg1);
            asm.push({ op: 'RET', args: [r] });
          } else asm.push({ op: 'RET', args: [] });
          break;
        }
        case 'ARR_LOAD': {
          const rd = newReg();
          const ridx = loadOperand(ins.arg2);
          asm.push({ op: 'LDA', args: [rd, ins.arg1, ridx] });
          asm.push({ op: 'ST', args: [ins.result, rd] });
          break;
        }
        case 'ARR_STORE': {
          const r = loadOperand(ins.arg1);
          const ridx = loadOperand(ins.arg2);
          asm.push({ op: 'STA', args: [ins.result, ridx, r] });
          break;
        }
        case 'ADDR_OF': {
          const rd = newReg();
          asm.push({ op: 'LEA', args: [rd, ins.arg1] });
          asm.push({ op: 'ST', args: [ins.result, rd] });
          break;
        }
        case 'PTR_LOAD': {
          const rp = loadOperand(ins.arg1);
          const rd = newReg();
          asm.push({ op: 'LDP', args: [rd, rp] });
          asm.push({ op: 'ST', args: [ins.result, rd] });
          break;
        }
        case 'PTR_STORE': {
          const r = loadOperand(ins.arg1);
          const rp = loadOperand(ins.result);
          asm.push({ op: 'STP', args: [rp, r] });
          break;
        }
        case 'MEMBER_LOAD': {
          const rd = newReg();
          asm.push({ op: 'LDM', args: [rd, ins.arg1, ins.arg2] });
          asm.push({ op: 'ST', args: [ins.result, rd] });
          break;
        }
        default:
          break;
      }
    }
    return asm.map((a, idx) => ({ index: idx, op: a.op, args: a.args }));
  }

  /* ------------------------------------------------------------
   TOP-LEVEL COMPILE PIPELINE
   ------------------------------------------------------------ */
  function collectSymbolTypes(globalScope) {
    const m = new Map();
    function walk(scope) {
      for (const [name, info] of scope.symbols) m.set(name, info.type);
      for (const c of scope.children) walk(c);
    }
    walk(globalScope);
    return m;
  }

  function symbolTableToJSON(scope) {
    return {
      name: scope.name,
      symbols: Array.from(scope.symbols.entries()).map(([name, info]) => ({
        name,
        type: info.type + '*'.repeat(info.pointerDepth || 0),
        kind: info.kind,
        isArray: !!info.isArray,
        arraySize: info.arraySize ?? null,
      })),
      children: scope.children.map(symbolTableToJSON),
    };
  }

  function astToJSON(node) {
    if (node === null || node === undefined) return null;
    if (Array.isArray(node)) return node.map(astToJSON);
    if (typeof node !== 'object') return node;
    const out = { nodeId: node.nodeId, type: node.type, line: node.line, col: node.col };
    for (const key in node) {
      if (['nodeId', 'type', 'line', 'col', 'scope', 'symbol'].includes(key)) continue;
      const v = node[key];
      if (v && typeof v === 'object') out[key] = astToJSON(v);
      else out[key] = v;
    }
    return out;
  }

  function countAstNodes(node) {
    if (!node || typeof node !== 'object') return 0;
    let count = node.nodeId ? 1 : 0;
    for (const key in node) {
      if (['nodeId', 'type', 'line', 'col', 'scope', 'symbol'].includes(key)) continue;
      const v = node[key];
      if (Array.isArray(v)) v.forEach(x => (count += countAstNodes(x)));
      else if (v && typeof v === 'object') count += countAstNodes(v);
    }
    return count;
  }

  function compile(source) {
    NODE_ID = 0;
    const result = {
      success: false,
      phases: {},
      errors: [],
      stats: {},
    };

    // Phase 0 + 1: preprocess + lex
    const pp = preprocess(source);
    const { tokens, errors: lexErrors } = lex(pp.text);
    const lexicon = classifyLexicon(tokens);
    result.phases.lexical = {
      includes: pp.includes,
      defines: pp.defines,
      tokenStream: lexicon.stream,
      identifierTable: lexicon.identifierTable,
      keywordTable: lexicon.keywordTable,
      operatorTable: lexicon.operatorTable,
      delimiterTable: lexicon.delimiterTable,
      literalTable: lexicon.literalTable,
      stringTable: lexicon.stringTable,
      charTable: lexicon.charTable,
      errors: lexErrors.map(e => ({ phase: 'lexical', severity: 'error', ...e })),
    };
    result.errors.push(...result.phases.lexical.errors);
    if (lexErrors.length) {
      result.stats = {
        tokens: lexicon.stream.length,
        identifiers: lexicon.identifierTable.length,
        keywords: lexicon.keywordTable.length,
        literals: lexicon.literalTable.length,
      };
      return result;
    }

    // Phase 2: parse
    let ast;
    try {
      const parser = new Parser(tokens);
      ast = parser.parseTranslationUnit();
    } catch (e) {
      const err = {
        phase: 'syntax',
        severity: 'error',
        message: e.message,
        line: e.line || 0,
        column: e.column || 0,
      };
      result.errors.push(err);
      result.phases.syntax = { ast: null, errors: [err] };
      result.stats = {
        tokens: lexicon.stream.length,
        identifiers: lexicon.identifierTable.length,
        keywords: lexicon.keywordTable.length,
        literals: lexicon.literalTable.length,
      };
      return result;
    }
    const astJSON = astToJSON(ast);
    result.phases.syntax = { ast: astJSON, errors: [], nodeCount: countAstNodes(ast) };

    // Phase 3: semantic
    const sem = new Semantic(ast);
    const semResult = sem.analyze();
    result.phases.semantic = {
      errors: semResult.errors,
      warnings: semResult.warnings,
      globalScope: symbolTableToJSON(semResult.globalScope),
      conversions: semResult.conversions,
    };
    result.errors.push(...semResult.errors);
    if (semResult.errors.length) {
      result.stats = {
        tokens: lexicon.stream.length,
        identifiers: lexicon.identifierTable.length,
        keywords: lexicon.keywordTable.length,
        literals: lexicon.literalTable.length,
        astNodes: result.phases.syntax.nodeCount,
      };
      return result;
    }

    // Phase 4: IR
    const irgen = new IRGen();
    const irCode = irgen.genProgram(ast);
    result.phases.intermediate = { code: irCode.map(formatInsForDisplay) };

    // Phase 5: optimize
    const optResult = optimize(irCode);
    result.phases.optimization = {
      before: irCode.map(formatInsForDisplay),
      after: optResult.optimized.map(formatInsForDisplay),
      stats: optResult.stats,
      totalOptimizations: optResult.totalOptimizations,
      log: optResult.log,
    };

    // Phase 6: target
    const symbolTypes = collectSymbolTypes(semResult.globalScope);
    const target = genTarget(optResult.optimized, symbolTypes);
    result.phases.target = {
      instructions: target.map(t => ({ index: t.index, text: formatTargetIns(t) })),
    };

    result.success = true;
    result.stats = {
      tokens: lexicon.stream.length,
      identifiers: lexicon.identifierTable.length,
      keywords: lexicon.keywordTable.length,
      literals: lexicon.literalTable.length,
      astNodes: result.phases.syntax.nodeCount,
      tacInstructions: irCode.length,
      optimizedInstructions: optResult.optimized.length,
      optimizations: optResult.totalOptimizations,
      targetInstructions: target.length,
    };
    return result;
  }

  function formatInsForDisplay(ins) {
    return {
      index: ins.index,
      op: ins.op,
      arg1: ins.arg1,
      arg2: ins.arg2,
      result: ins.result,
      text: fmt(ins),
    };
  }
  function formatTargetIns(t) {
    return `${t.op.padEnd(6)} ${t.args.join(', ')}`;
  }

  return {
    compile,
    preprocess,
    lex,
    classifyLexicon,
    Parser,
    Semantic,
    IRGen,
    optimize,
    genTarget,
    astToJSON,
  };
});
