import { invoke } from '@tauri-apps/api/core';
import { useTabStore } from './useTabStore';
import { useAnalysisStore } from './analysisStore';
import type {
  AnalysisDiagnostic,
  AnalysisIssue,
  AnalysisSeverity,
  CppcheckIssue,
} from './analysisStore';
import type {
  AnalysisRule,
  AppSettings,
  RuleSeverity,
} from '../../features/Settings/settingsTypes';
import { loadAppSettings } from '../../features/Settings/useSettingsStore';


export type { CppcheckIssue };


export interface AnalysisResult {
  success: boolean;
  exit_code: number | null;
  gcc_output: string;
  cppcheck_output: string;
  cppcheck_exit_code: number | null;
  cppcheck_success: boolean;
  cppcheck_issues: CppcheckIssue[];
}


export interface AnalysisEventDetail {
  fileId: string;
  filePath: string;
  success: boolean;
  exitCode: number | null;
  gccOutput: string;
  cppcheckOutput: string;
}


interface DiagnosticLocation {
  filePath: string;
  line: number;
  column: number;
}


interface ParsedDiagnostic {
  diagnostic: AnalysisDiagnostic;
  location: DiagnosticLocation;
}


const requests = new Map<string, symbol>();


const CANONICAL_TO_RULE_ID: Record<string, string> = {
  'unused-variable': 'R001',
  'infinite-loop': 'R002',
  'unsafe-recursion': 'R003',
  'recursion-depth-risk': 'R004',
  'expensive-loop-operation': 'R005',
  'tle-complexity-warning': 'R006',
  'missing-return': 'R007',
  'null-pointer': 'R008',
  'redundant-code': 'R009',
};


const GCC_RULE_TO_CANONICAL: Record<string, string> = {
  '-Wunused-variable': 'unused-variable',
  '-Wunused-but-set-variable': 'unused-variable',
  '-Wunused-but-set-parameter': 'unused-variable',
  '-Wunused-parameter': 'unused-variable',
  '-Wunused-value': 'unused-variable',
  '-Wunused-function': 'unused-variable',
  '-Wunused-label': 'unused-variable',
  '-Wunused-local-typedefs': 'unused-variable',
  '-Wunused-const-variable': 'unused-variable',
  '-Wanalyzer-dead-store': 'unused-variable',

  '-Winfinite-loop': 'infinite-loop',
  '-Wanalyzer-infinite-loop': 'infinite-loop',
  '-Waggressive-loop-optimizations': 'infinite-loop',

  '-Winfinite-recursion': 'unsafe-recursion',
  '-Wanalyzer-infinite-recursion': 'unsafe-recursion',

  '-Wreturn-type': 'missing-return',
  '-Wreturn-local-addr': 'missing-return',

  '-Wuninitialized': 'uninitialized-variable',
  '-Wmaybe-uninitialized': 'uninitialized-variable',
  '-Wanalyzer-use-of-uninitialized-value': 'uninitialized-variable',

  '-Wnull-dereference': 'null-pointer',
  '-Wanalyzer-null-dereference': 'null-pointer',
  '-Wanalyzer-possible-null-dereference': 'null-pointer',
  '-Wanalyzer-null-argument': 'null-pointer',
  '-Wanalyzer-possible-null-argument': 'null-pointer',
  '-Wnonnull': 'null-pointer',

  '-Warray-bounds': 'array-bounds',
  '-Wstringop-overflow': 'array-bounds',
  '-Wanalyzer-out-of-bounds': 'array-bounds',

  '-Wanalyzer-malloc-leak': 'memory-leak',
  '-Wanalyzer-file-leak': 'memory-leak',
  '-Wanalyzer-double-free': 'double-free',
  '-Wanalyzer-use-after-free': 'use-after-free',

  '-Wdiv-by-zero': 'division-by-zero',

  '-Wunreachable-code': 'redundant-code',
  '-Wredundant-decls': 'redundant-code',
  '-Wtautological-compare': 'redundant-code',
  '-Wself-assign': 'redundant-code',
  '-Wunused-comparison': 'redundant-code',
  '-Wlogical-op': 'redundant-code',
  '-Wduplicated-cond': 'redundant-code',
  '-Wduplicated-branches': 'redundant-code',

  '-Wformat': 'format-argument',
  '-Wformat=1': 'format-argument',
  '-Wformat=2': 'format-argument',
  '-Wformat-extra-args': 'format-argument',
  '-Wformat-security': 'format-argument',
};


const CPPCHECK_RULE_TO_CANONICAL: Record<string, string> = {
  unusedVariable: 'unused-variable',
  unreadVariable: 'unused-variable',
  unusedStructMember: 'unused-variable',
  unusedAllocatedMemory: 'unused-variable',
  uselessAssignment: 'unused-variable',
  unusedFunction: 'unused-variable',
  unusedLabel: 'unused-variable',
  unusedLabelSwitch: 'unused-variable',
  unusedLabelConfiguration: 'unused-variable',
  unusedPrivateFunction: 'unused-variable',
  unassignedVariable: 'unused-variable',

  infiniteLoop: 'infinite-loop',
  knownConditionTrueFalse: 'infinite-loop',

  infiniteRecursion: 'unsafe-recursion',

  missingReturn: 'missing-return',
  returnDanglingLifetime: 'missing-return',
  returnAddressOfAutoVariable: 'missing-return',
  returnLocalVariable: 'missing-return',

  uninitvar: 'uninitialized-variable',
  uninitdata: 'uninitialized-variable',
  uninitStructMember: 'uninitialized-variable',

  nullPointer: 'null-pointer',
  nullPointerRedundantCheck: 'null-pointer',
  nullPointerArithmetic: 'null-pointer',
  nullPointerOutOfMemory: 'null-pointer',
  nullPointerDefaultArg: 'null-pointer',
  ctunullpointer: 'null-pointer',

  arrayIndexOutOfBounds: 'array-bounds',
  bufferAccessOutOfBounds: 'array-bounds',
  negativeIndex: 'array-bounds',

  memleak: 'memory-leak',
  memleakOnRealloc: 'memory-leak',
  resourceLeak: 'memory-leak',
  doubleFree: 'double-free',
  deallocuse: 'use-after-free',

  zerodiv: 'division-by-zero',
  zerodivcond: 'division-by-zero',

  unreachableCode: 'redundant-code',
  duplicateCondition: 'redundant-code',
  duplicateBranch: 'redundant-code',
  duplicateExpression: 'redundant-code',
  duplicateExpressionTernary: 'redundant-code',
  redundantAssignment: 'redundant-code',
  redundantCondition: 'redundant-code',
  redundantIfRemove: 'redundant-code',
  uselessAssignmentArg: 'redundant-code',
  uselessAssignmentPtrArg: 'redundant-code',
  constStatement: 'redundant-code',
  selfAssignment: 'redundant-code',
  sameExpression: 'redundant-code',
  knownArgument: 'redundant-code',
  clarifyCondition: 'redundant-code',

  wrongPrintfScanfArgs: 'format-argument',
  invalidPrintfArgType_sint: 'format-argument',
  invalidPrintfArgType_uint: 'format-argument',
  invalidPrintfArgType_float: 'format-argument',
  invalidScanfArgType_int: 'format-argument',
};


const SEVERITY_WEIGHT: Record<AnalysisSeverity, number> = {
  error: 3,
  warning: 2,
  info: 1,
};


function mapRuleSeverity(severity: RuleSeverity): AnalysisSeverity {
  if (severity === 'Error') return 'error';
  if (severity === 'Warning') return 'warning';
  return 'info';
}


function cleanOutput(text: string): string {
  return text
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\r\n/g, '\n');
}


function normalizeDiagnosticPath(
  path: string | undefined
): string {
  if (!path) {
    return '';
  }

  return path
    .replace(/^\\\\\?\\/, '')
    .replace(/\\/g, '/')
    .toLowerCase();
}


function isAbsolutePath(path: string): boolean {
  return (
    path.startsWith('/') ||
    /^[a-zA-Z]:[\\/]/.test(path) ||
    path.startsWith('\\\\')
  );
}


function getDirectoryName(
  filePath: string
): string {
  const normalized = filePath.replace(/\\/g, '/');
  const index = normalized.lastIndexOf('/');

  if (index <= 0) {
    return '';
  }

  return normalized.slice(0, index);
}


function resolveCppcheckPath(
  issuePath: string,
  analyzedFilePath: string
): string {
  const normalizedIssuePath = (issuePath ?? '')
    .replace(/\\/g, '/')
    .trim();

  if (!normalizedIssuePath) {
    return analyzedFilePath;
  }

  if (isAbsolutePath(normalizedIssuePath)) {
    return normalizedIssuePath;
  }

  const directory = getDirectoryName(
    analyzedFilePath
  );

  if (!directory) {
    return normalizedIssuePath;
  }

  return `${directory}/${normalizedIssuePath}`;
}


function parseGccDiagnostics(
  output: string
): ParsedDiagnostic[] {
  const parsed: ParsedDiagnostic[] = [];
  let current: ParsedDiagnostic | null = null;


  for (const text of output.split('\n')) {
    const match = text.match(
      /^(.*?):(\d+):(?:(\d+):)?\s*(fatal error|error|warning|note):\s*(.*)$/
    );


    if (!match) {
      if (current) {
        current.diagnostic.raw += `\n${text}`;
      }
      continue;
    }


    const [
      ,
      filePath,
      line,
      column,
      kind,
      message,
    ] = match;


    if (kind === 'note' && current) {
      current.diagnostic.raw += `\n${text}`;
      continue;
    }


    const optionMatch = message.match(
      /\s+\[(-W[^\]]+)\]\s*$/
    );

    const severity: AnalysisSeverity =
      kind === 'warning'
        ? 'warning'
        : kind === 'note'
          ? 'info'
          : 'error';


    current = {
      diagnostic: {
        id: `gcc-diagnostic-${parsed.length}`,
        source: 'gcc',
        ruleId: optionMatch?.[1] ?? null,
        severity,
        message: message.replace(
          /\s+\[(-W[^\]]+)\]\s*$/,
          ''
        ),
        raw: text,
      },
      location: {
        filePath: filePath.trim(),
        line: Number(line),
        column: Number(column || 1),
      },
    };


    parsed.push(current);
  }


  return parsed;
}


function normalizeCppcheckSeverity(
  severity: string
): AnalysisSeverity {
  if (severity === 'error') {
    return 'error';
  }

  if (severity === 'warning') {
    return 'warning';
  }

  return 'info';
}


function parseCppcheckDiagnostics(
  issues: CppcheckIssue[],
  analyzedFilePath: string
): ParsedDiagnostic[] {
  return issues.map((issue, index) => ({
    diagnostic: {
      id:
        issue.id ||
        `cppcheck-diagnostic-${index}`,
      source: 'cppcheck',
      ruleId:
        (issue.option && issue.option.trim()) ||
        (issue.id && !issue.id.startsWith('cppcheck-') ? issue.id : null),
      severity: normalizeCppcheckSeverity(
        issue.severity ?? ''
      ),
      message: issue.message ?? '',
      raw: issue.raw ?? '',
    },
    location: {
      filePath: resolveCppcheckPath(
        issue.filePath ?? '',
        analyzedFilePath
      ),
      line: issue.line ?? 1,
      column: issue.column ?? 1,
    },
  }));
}


function getCanonicalRuleId(
  diagnostic: AnalysisDiagnostic
): string | null {
  if (!diagnostic.ruleId) {
    return null;
  }

  if (diagnostic.ruleId in CANONICAL_TO_RULE_ID) {
    return diagnostic.ruleId;
  }

  if (diagnostic.source === 'gcc') {
    const normalizedFlag = diagnostic.ruleId.replace(/=.*$/, '');
    return (
      GCC_RULE_TO_CANONICAL[diagnostic.ruleId] ??
      GCC_RULE_TO_CANONICAL[normalizedFlag] ??
      null
    );
  }

  if (diagnostic.source === 'cppcheck') {
    return (
      CPPCHECK_RULE_TO_CANONICAL[
        diagnostic.ruleId
      ] ?? null
    );
  }

  return null;
}


function applyRulesConfiguration(
  diagnostics: ParsedDiagnostic[],
  rulesMap: Map<string, AnalysisRule>
): ParsedDiagnostic[] {
  const filtered: ParsedDiagnostic[] = [];

  for (const item of diagnostics) {
    const canonical = getCanonicalRuleId(item.diagnostic);
    const settingsRuleId = canonical
      ? CANONICAL_TO_RULE_ID[canonical]
      : undefined;

    if (!settingsRuleId) {
      filtered.push(item);
      continue;
    }

    const ruleConfig = rulesMap.get(settingsRuleId);
    if (!ruleConfig) {
      filtered.push(item);
      continue;
    }

    if (!ruleConfig.enabled) {
      continue;
    }

    filtered.push({
      ...item,
      diagnostic: {
        ...item.diagnostic,
        severity: mapRuleSeverity(ruleConfig.severity),
      },
    });
  }

  return filtered;
}


function sanitizeCCodePreservingLines(source: string): string {
  let result = '';
  let i = 0;
  const n = source.length;

  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];

    if (ch === '/' && next === '/') {
      while (i < n && source[i] !== '\n') {
        result += ' ';
        i++;
      }
      continue;
    }

    if (ch === '/' && next === '*') {
      result += '  ';
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) {
        result += source[i] === '\n' ? '\n' : ' ';
        i++;
      }
      if (i < n) {
        result += '  ';
        i += 2;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      const quote = ch;
      result += quote;
      i++;
      while (i < n && source[i] !== quote) {
        if (source[i] === '\\' && i + 1 < n) {
          result += source[i + 1] === '\n' ? '\n' : '  ';
          i += 2;
          continue;
        }
        result += source[i] === '\n' ? '\n' : ' ';
        i++;
      }
      if (i < n) {
        result += quote;
        i++;
      }
      continue;
    }

    result += ch;
    i++;
  }

  return result;
}


function evaluateCustomRules(
  sourceCode: string,
  filePath: string,
  rulesMap: Map<string, AnalysisRule>
): ParsedDiagnostic[] {
  const results: ParsedDiagnostic[] = [];
  if (!sourceCode.trim()) return results;

  const sanitized = sanitizeCCodePreservingLines(sourceCode);
  const lines = sanitized.split('\n');

  const pushRuleDiagnostic = (
    ruleId: string,
    canonicalRuleId: string,
    line: number,
    column: number,
    message: string
  ) => {
    const ruleConfig = rulesMap.get(ruleId);
    if (!ruleConfig || !ruleConfig.enabled) return;

    results.push({
      diagnostic: {
        id: `rule-engine-${ruleId}-${line}-${results.length}`,
        source: 'cppcheck',
        ruleId: canonicalRuleId,
        severity: mapRuleSeverity(ruleConfig.severity),
        message,
        raw: `[${ruleId}: ${ruleConfig.name}] Line ${line}: ${message}`,
      },
      location: {
        filePath,
        line,
        column,
      },
    });
  };

  // R002: Suspicious Infinite Loops
  if (rulesMap.get('R002')?.enabled) {
    for (let idx = 0; idx < lines.length; idx++) {
      const lineText = lines[idx];
      const infMatch = lineText.match(/\b(?:while\s*\(\s*(?:1|true)\s*\)|for\s*\(\s*;\s*;\s*\))/);
      if (!infMatch) continue;

      const rest = lines.slice(idx).join('\n');
      const braceStart = rest.indexOf('{');
      let bodyText = '';

      if (braceStart !== -1) {
        let depth = 0;
        let endIdx = braceStart;
        for (let k = braceStart; k < rest.length; k++) {
          if (rest[k] === '{') depth++;
          else if (rest[k] === '}') {
            depth--;
            if (depth === 0) {
              endIdx = k;
              break;
            }
          }
        }
        bodyText = rest.slice(braceStart, endIdx + 1);
      } else {
        bodyText = rest.split(';')[0] ?? '';
      }

      if (!/\b(?:break|return|goto|exit|abort)\b/.test(bodyText)) {
        pushRuleDiagnostic(
          'R002',
          'infinite-loop',
          idx + 1,
          (infMatch.index ?? 0) + 1,
          'Suspicious infinite loop without an explicit break, return, or exit condition.'
        );
      }
    }
  }

  // R005: Expensive Repeated Operations & R006: Constraint-aware TLE Warnings
  let braceDepth = 0;
  const loopBraceDepths: number[] = [];

  for (let idx = 0; idx < lines.length; idx++) {
    const lineText = lines[idx];

    while (
      loopBraceDepths.length > 0 &&
      braceDepth < loopBraceDepths[loopBraceDepths.length - 1]
    ) {
      loopBraceDepths.pop();
    }

    const loopMatch = lineText.match(/\b(for|while|do)\b/);
    if (loopMatch) {
      const currentLoopDepth = loopBraceDepths.length + 1;

      if (rulesMap.get('R006')?.enabled) {
        if (currentLoopDepth >= 3) {
          pushRuleDiagnostic(
            'R006',
            'tle-complexity-warning',
            idx + 1,
            (loopMatch.index ?? 0) + 1,
            `Nested loop depth ${currentLoopDepth} (O(N^${currentLoopDepth})) may exceed the execution time limit (TLE).`
          );
        } else if (/\b(?:100000000\d*|1e[89])\b/i.test(lineText)) {
          pushRuleDiagnostic(
            'R006',
            'tle-complexity-warning',
            idx + 1,
            (loopMatch.index ?? 0) + 1,
            'Loop iteration bound (>= 10^8) may exceed the execution time limit (TLE).'
          );
        }
      }

      if (rulesMap.get('R005')?.enabled) {
        const headerCallMatch = lineText.match(/\b(strlen|pow|sqrt)\s*\(/);
        if (headerCallMatch) {
          pushRuleDiagnostic(
            'R005',
            'expensive-loop-operation',
            idx + 1,
            (headerCallMatch.index ?? 0) + 1,
            `Repeated call to '${headerCallMatch[1]}()' inside loop header can degrade performance to O(N^2).`
          );
        }
      }

      if (lineText.includes('{')) {
        loopBraceDepths.push(braceDepth + 1);
      }
    } else if (loopBraceDepths.length > 0 && rulesMap.get('R005')?.enabled) {
      const bodyCallMatch = lineText.match(/\b(malloc|calloc|realloc|pow|sqrt)\s*\(/);
      if (bodyCallMatch) {
        pushRuleDiagnostic(
          'R005',
          'expensive-loop-operation',
          idx + 1,
          (bodyCallMatch.index ?? 0) + 1,
          `Expensive operation '${bodyCallMatch[1]}()' executed repeatedly inside a loop.`
        );
      }
    }

    for (const ch of lineText) {
      if (ch === '{') braceDepth++;
      else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1);
    }
  }

  // R003, R004, & R008
  if (
    rulesMap.get('R003')?.enabled ||
    rulesMap.get('R004')?.enabled ||
    rulesMap.get('R008')?.enabled
  ) {
    const ignoredKeywords = new Set(['if', 'else', 'for', 'while', 'switch', 'return', 'sizeof']);
    const funcRegex = /(?:^|\n)[ \t]*(?:[a-zA-Z_]\w*[\s*]+)+([a-zA-Z_]\w*)\s*\(([^;{}]*)\)\s*\{/g;
    let match: RegExpExecArray | null;

    while ((match = funcRegex.exec(sanitized)) !== null) {
      const funcName = match[1];
      if (ignoredKeywords.has(funcName)) continue;

      const openBraceIdx = match.index + match[0].length - 1;
      let depth = 0;
      let closeBraceIdx = openBraceIdx;

      for (let k = openBraceIdx; k < sanitized.length; k++) {
        if (sanitized[k] === '{') depth++;
        else if (sanitized[k] === '}') {
          depth--;
          if (depth === 0) {
            closeBraceIdx = k;
            break;
          }
        }
      }

      const body = sanitized.slice(openBraceIdx + 1, closeBraceIdx);
      const startLine = sanitized.slice(0, openBraceIdx).split('\n').length;

      if (rulesMap.get('R008')?.enabled) {
        const bodyLines = body.split('\n');
        const nullVars = new Set<string>();

        for (let bIdx = 0; bIdx < bodyLines.length; bIdx++) {
          const bLine = bodyLines[bIdx];
          const actualLine = startLine + bIdx;
          const directNullMatch = bLine.match(
            /\*\s*(?:\(\s*[^)]+\s*\)\s*)?(?:NULL|0)\b/
          );
          if (directNullMatch) {
            pushRuleDiagnostic(
              'R008',
              'null-pointer',
              actualLine,
              (directNullMatch.index ?? 0) + 1,
              'Dereference of NULL pointer literal.'
            );
          }

          for (const ptrName of Array.from(nullVars)) {
            const derefRegex = new RegExp(
              `(?:\\*\\s*${ptrName}\\b|\\b${ptrName}\\s*->|\\b${ptrName}\\s*\\[)`
            );
            const derefMatch = bLine.match(derefRegex);
            if (derefMatch) {
              pushRuleDiagnostic(
                'R008',
                'null-pointer',
                actualLine,
                (derefMatch.index ?? 0) + 1,
                `Potential null pointer dereference of '${ptrName}'.`
              );
              continue;
            }

            const guardRegex = new RegExp(`\\bif\\s*\\([^)]*\\b${ptrName}\\b`);
            const reassignRegex = new RegExp(
              `\\b${ptrName}\\s*=\\s*(?!(?:NULL|0)\\b)`
            );
            if (guardRegex.test(bLine) || reassignRegex.test(bLine)) {
              nullVars.delete(ptrName);
            }
          }

          const declNullMatch = bLine.match(
            /\*\s*([a-zA-Z_]\w*)\s*=\s*(?:NULL|0)\b/
          );
          if (declNullMatch) {
            nullVars.add(declNullMatch[1]);
          } else {
            const assignNullMatch = bLine.match(
              /\b([a-zA-Z_]\w*)\s*=\s*(?:NULL|0)\s*;/
            );
            if (assignNullMatch) {
              nullVars.add(assignNullMatch[1]);
            }
          }
        }
      }

      if (funcName === 'main') continue;

      const callRegex = new RegExp(`\\b${funcName}\\s*\\(`);
      const callMatch = callRegex.exec(body);

      if (!callMatch) continue;

      const callLineOffset = body.slice(0, callMatch.index).split('\n').length - 1;
      const callLine = startLine + callLineOffset;

      if (rulesMap.get('R003')?.enabled) {
        const beforeCall = body.slice(0, callMatch.index);
        const hasBaseCaseGuard =
          /\bif\s*\([^)]*\)\s*(?:\{[^}]*\breturn\b|\breturn\b)/.test(beforeCall) ||
          /\bswitch\s*\(/.test(beforeCall);

        if (!hasBaseCaseGuard) {
          pushRuleDiagnostic(
            'R003',
            'unsafe-recursion',
            callLine,
            1,
            `Recursive call in '${funcName}()' is not guarded by an early base-case return.`
          );
        }
      }

      if (rulesMap.get('R004')?.enabled) {
        const hasLargeLocalArray = /\[\s*(?:\d{5,}|[1-9]\d*\s*\*\s*\d{3,})\s*\]/.test(body);
        const hasLinearStep = new RegExp(
          `\\b${funcName}\\s*\\([^)]*(?:-\\s*1|\\+\\s*1|--|\\+\\+)`
        ).test(body);

        if (hasLargeLocalArray || hasLinearStep) {
          pushRuleDiagnostic(
            'R004',
            'recursion-depth-risk',
            callLine,
            1,
            hasLargeLocalArray
              ? `Recursive function '${funcName}()' allocates a large local stack array and may cause stack overflow.`
              : `Linear recursion in '${funcName}()' may risk stack overflow on deep inputs (N >= 10^5).`
          );
        }
      }
    }
  }

  // R009: Redundant Code
  if (rulesMap.get('R009')?.enabled) {
    let blockDepth = 0;
    const terminatedAtDepth = new Set<number>();

    for (let idx = 0; idx < lines.length; idx++) {
      const lineText = lines[idx];
      const trimmed = lineText.trim();

      if (trimmed.startsWith('}') || /^(?:case\b|default\s*:)/.test(trimmed)) {
        terminatedAtDepth.delete(blockDepth);
      } else if (trimmed.length > 0 && terminatedAtDepth.has(blockDepth)) {
        pushRuleDiagnostic(
          'R009',
          'redundant-code',
          idx + 1,
          1,
          'Unreachable redundant statement after control-flow termination.'
        );
        terminatedAtDepth.delete(blockDepth);
      }

      const selfCompareMatch = lineText.match(
        /\b([a-zA-Z_]\w*)\s*(?:==|!=|<=|>=)\s*\1\b/
      );
      if (selfCompareMatch) {
        pushRuleDiagnostic(
          'R009',
          'redundant-code',
          idx + 1,
          (selfCompareMatch.index ?? 0) + 1,
          `Redundant self-comparison on '${selfCompareMatch[1]}' always evaluates to a constant.`
        );
      }

      const selfAssignMatch = lineText.match(
        /(?:^|[;{}])\s*([a-zA-Z_]\w*)\s*=\s*\1\s*;/
      );
      if (selfAssignMatch) {
        pushRuleDiagnostic(
          'R009',
          'redundant-code',
          idx + 1,
          (selfAssignMatch.index ?? 0) + 1,
          `Redundant self-assignment of '${selfAssignMatch[1]}'.`
        );
      }

      for (const ch of lineText) {
        if (ch === '{') {
          blockDepth++;
        } else if (ch === '}') {
          terminatedAtDepth.delete(blockDepth);
          blockDepth = Math.max(0, blockDepth - 1);
        }
      }

      if (
        blockDepth > 0 &&
        !trimmed.startsWith('if') &&
        !trimmed.startsWith('else') &&
        !trimmed.startsWith('for') &&
        !trimmed.startsWith('while') &&
        /^(?:return\b[^;]*;|break\s*;|continue\s*;|exit\s*\([^;]*\)\s*;)$/.test(trimmed)
      ) {
        terminatedAtDepth.add(blockDepth);
      }
    }
  }

  return results;
}


function createIssue(
  parsed: ParsedDiagnostic,
  id: string
): AnalysisIssue {
  const canonicalRuleId = getCanonicalRuleId(
    parsed.diagnostic
  );
  const settingsRuleId = canonicalRuleId
    ? CANONICAL_TO_RULE_ID[canonicalRuleId]
    : undefined;

  return {
    id,
    filePath: parsed.location.filePath,
    line: parsed.location.line,
    column: parsed.location.column,
    severity: parsed.diagnostic.severity,
    message: parsed.diagnostic.message,
    ruleId:
      canonicalRuleId && settingsRuleId
        ? `${settingsRuleId} (${canonicalRuleId})`
        : canonicalRuleId,
    sources: [parsed.diagnostic.source],
    diagnostics: [parsed.diagnostic],
  };
}


function addDiagnostic(
  issue: AnalysisIssue,
  parsed: ParsedDiagnostic
): void {
  if (
    !issue.sources.includes(
      parsed.diagnostic.source
    )
  ) {
    issue.sources.push(
      parsed.diagnostic.source
    );
  }

  issue.diagnostics.push(parsed.diagnostic);

  if (
    SEVERITY_WEIGHT[
      parsed.diagnostic.severity
    ] > SEVERITY_WEIGHT[issue.severity]
  ) {
    issue.severity =
      parsed.diagnostic.severity;
    issue.message = parsed.diagnostic.message;
  }
}


function groupDiagnostics(
  gccDiagnostics: ParsedDiagnostic[],
  cppcheckDiagnostics: ParsedDiagnostic[],
  customRuleDiagnostics: ParsedDiagnostic[]
): AnalysisIssue[] {
  const groups = new Map<
    string,
    AnalysisIssue
  >();
  const standalone: AnalysisIssue[] = [];
  let standaloneIndex = 0;

  const allDiagnostics = [
    ...gccDiagnostics,
    ...cppcheckDiagnostics,
    ...customRuleDiagnostics,
  ];

  for (const parsed of allDiagnostics) {
    const canonicalRuleId =
      getCanonicalRuleId(parsed.diagnostic);

    if (!canonicalRuleId) {
      standalone.push(
        createIssue(
          parsed,
          `standalone-issue-${standaloneIndex++}`
        )
      );

      continue;
    }

    const key = `${normalizeDiagnosticPath(
      parsed.location.filePath
    )}:${parsed.location.line}:${canonicalRuleId}`;

    const existing = groups.get(key);

    if (existing) {
      if (
        !existing.sources.includes(
          parsed.diagnostic.source
        )
      ) {
        addDiagnostic(existing, parsed);
      }
      continue;
    }

    const issue = createIssue(
      parsed,
      `issue-${
        groups.size + standalone.length
      }`
    );

    groups.set(key, issue);
  }

  return [
    ...Array.from(groups.values()),
    ...standalone,
  ];
}


function buildFilteredIssues(
  gccOutput: string,
  cppcheckIssues: CppcheckIssue[],
  sourceSnapshot: string,
  filePath: string,
  rulesMap: Map<string, AnalysisRule>
): AnalysisIssue[] {
  const gccDiagnostics = applyRulesConfiguration(
    parseGccDiagnostics(gccOutput),
    rulesMap
  );

  const cppcheckDiagnostics = applyRulesConfiguration(
    parseCppcheckDiagnostics(
      cppcheckIssues,
      filePath
    ),
    rulesMap
  );

  const customRuleDiagnostics = evaluateCustomRules(
    sourceSnapshot,
    filePath,
    rulesMap
  );

  return groupDiagnostics(
    gccDiagnostics,
    cppcheckDiagnostics,
    customRuleDiagnostics
  );
}


export async function reapplyAnalysisRules(
  providedSettings?: AppSettings
): Promise<void> {
  const settings = providedSettings ?? (await loadAppSettings());
  const rulesMap = new Map<string, AnalysisRule>(
    settings.rules.map((rule) => [rule.id, rule])
  );

  const store = useAnalysisStore.getState();
  const openFiles = useTabStore.getState().openFiles;

  for (const existing of Object.values(store.results)) {
    const currentFile = openFiles.get(existing.fileId);

    if (
      currentFile &&
      currentFile.path &&
      currentFile.savedContent !== existing.sourceSnapshot
    ) {
      void analyzeFile(existing.fileId, currentFile.path);
      continue;
    }

    if (existing.status !== 'done') continue;

    const issues = buildFilteredIssues(
      existing.gccOutput,
      existing.cppcheckIssues ?? [],
      existing.sourceSnapshot,
      existing.filePath,
      rulesMap
    );

    store.setResult({
      ...existing,
      issues,
    });
  }
}


const SETTINGS_LISTENER_FLAG = '__ccomp_analysis_settings_listener__';

if (
  typeof window !== 'undefined' &&
  !(window as unknown as Record<string, boolean>)[SETTINGS_LISTENER_FLAG]
) {
  (window as unknown as Record<string, boolean>)[SETTINGS_LISTENER_FLAG] = true;
  window.addEventListener('onSettingsUpdated', (event: Event) => {
    const updatedSettings = (event as CustomEvent<AppSettings>).detail;
    void reapplyAnalysisRules(updatedSettings);
  });
}


export async function analyzeFile(
  fileId: string,
  filePath: string
): Promise<boolean> {
  const file = useTabStore
    .getState()
    .openFiles.get(fileId);

  if (
    !file ||
    !filePath ||
    !/\.c$/i.test(filePath)
  ) {
    return false;
  }

  const request = Symbol(fileId);
  requests.set(fileId, request);

  const sourceSnapshot = file.savedContent;

  useAnalysisStore.getState().setResult({
    fileId,
    filePath,
    status: 'running',
    success: false,
    exitCode: null,
    gccOutput: '',
    cppcheckOutput: '',
    cppcheckExitCode: null,
    cppcheckSuccess: false,
    cppcheckIssues: [],
    issues: [],
    sourceSnapshot,
  });

  try {
    const [result, settings] = await Promise.all([
      invoke<AnalysisResult>('analyze_file', {
        filePath,
      }),
      loadAppSettings(),
    ]);

    console.log(
      '[CPPCHECK ISSUES RAW]',
      result.cppcheck_issues
    );

    if (requests.get(fileId) !== request) {
      return false;
    }

    if (
      !useTabStore
        .getState()
        .openFiles.has(fileId)
    ) {
      return false;
    }

    const rulesMap = new Map<string, AnalysisRule>(
      settings.rules.map((rule) => [rule.id, rule])
    );

    const gccOutput = cleanOutput(
      result.gcc_output
    );

    const cppcheckOutput = cleanOutput(
      result.cppcheck_output
    );

    const cppcheckIssues = result.cppcheck_issues ?? [];

    const issues = buildFilteredIssues(
      gccOutput,
      cppcheckIssues,
      sourceSnapshot,
      filePath,
      rulesMap
    );

    useAnalysisStore.getState().setResult({
      fileId,
      filePath,
      status: 'done',
      success: result.success,
      exitCode: result.exit_code,
      gccOutput,
      cppcheckOutput,
      cppcheckExitCode:
        result.cppcheck_exit_code,
      cppcheckSuccess:
        result.cppcheck_success,
      cppcheckIssues,
      issues,
      sourceSnapshot,
    });

    const detail: AnalysisEventDetail = {
      fileId,
      filePath,
      success: result.success,
      exitCode: result.exit_code,
      gccOutput,
      cppcheckOutput,
    };

    window.dispatchEvent(
      new CustomEvent<AnalysisEventDetail>(
        'onAnalysisCompleted',
        {
          detail,
        }
      )
    );

    console.log('[ANALYZE RESULT]', result);
    console.log('[ANALYZE ISSUES]', issues);

    return true;
  } catch (error) {
    if (requests.get(fileId) !== request) {
      return false;
    }

    if (
      !useTabStore
        .getState()
        .openFiles.has(fileId)
    ) {
      return false;
    }

    useAnalysisStore.getState().setResult({
      fileId,
      filePath,
      status: 'failed',
      success: false,
      exitCode: null,
      gccOutput: '',
      cppcheckOutput: '',
      cppcheckExitCode: null,
      cppcheckSuccess: false,
      cppcheckIssues: [],
      issues: [],
      sourceSnapshot,
    });

    window.dispatchEvent(
      new CustomEvent<AnalysisEventDetail>(
        'onAnalysisCompleted',
        {
          detail: {
            fileId,
            filePath,
            success: false,
            exitCode: null,
            gccOutput: '',
            cppcheckOutput: '',
          },
        }
      )
    );

    console.error(
      '[ANALYZE] Gagal menjalankan analisis:',
      error
    );
    
    console.error('[ANALYZE ERROR TYPE]', typeof error);
    console.error('[ANALYZE ERROR DETAIL]', error);
    console.error('[ANALYZE ERROR STRING]', String(error));
    console.error('[ANALYZE ERROR JSON]', JSON.stringify(error));

    return false;
  } finally {
    if (requests.get(fileId) === request) {
      requests.delete(fileId);
    }
  }
}


export async function analyzeActiveFile(): Promise<boolean> {
  const state = useTabStore.getState();
  const fileId = state.activeFileId;

  if (!fileId) {
    return false;
  }

  const file = state.openFiles.get(fileId);

  if (!file?.path) {
    return false;
  }

  return analyzeFile(fileId, file.path);
}