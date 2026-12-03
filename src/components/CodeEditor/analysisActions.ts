import { invoke } from '@tauri-apps/api/core';
import { useTabStore } from './useTabStore';
import { useAnalysisStore } from './analysisStore';
import type {
  AnalysisDiagnostic,
  AnalysisIssue,
  AnalysisSeverity,
  AnalysisSource,
} from './analysisStore';


export interface CppcheckIssue {
  id: string;
  filePath: string;
  line: number;
  column: number;
  severity: string;
  message: string;
  option: string | null;
  source: string;
  raw: string;
}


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


const GCC_RULE_TO_CANONICAL: Record<string, string> = {
  '-Wunused-variable': 'unused-variable',
  '-Wunused-but-set-variable': 'unused-variable',

  '-Wuninitialized': 'uninitialized-variable',
  '-Wmaybe-uninitialized': 'uninitialized-variable',

  '-Wnull-dereference': 'null-pointer',
  '-Wanalyzer-null-dereference': 'null-pointer',

  '-Warray-bounds': 'array-bounds',
  '-Wstringop-overflow': 'array-bounds',

  '-Wanalyzer-malloc-leak': 'memory-leak',
  '-Wanalyzer-double-free': 'double-free',
  '-Wanalyzer-use-after-free': 'use-after-free',

  '-Wdiv-by-zero': 'division-by-zero',
  '-Wunreachable-code': 'unreachable-code',

  '-Wformat': 'format-argument',
  '-Wformat=1': 'format-argument',
  '-Wformat=2': 'format-argument',
};


const CPPCHECK_RULE_TO_CANONICAL: Record<string, string> = {
  unusedVariable: 'unused-variable',
  unreadVariable: 'unused-variable',
  unusedStructMember: 'unused-variable',

  uninitvar: 'uninitialized-variable',
  uninitdata: 'uninitialized-variable',

  nullPointer: 'null-pointer',
  nullPointerRedundantCheck: 'null-pointer',

  arrayIndexOutOfBounds: 'array-bounds',
  bufferAccessOutOfBounds: 'array-bounds',

  memleak: 'memory-leak',
  doubleFree: 'double-free',
  deallocuse: 'use-after-free',

  zerodiv: 'division-by-zero',
  zerodivcond: 'division-by-zero',

  unreachableCode: 'unreachable-code',

  wrongPrintfScanfArgs: 'format-argument',

  duplicateCondition: 'duplicate-condition',
  duplicateBranch: 'duplicate-branch',
};


const SEVERITY_WEIGHT: Record<AnalysisSeverity, number> = {
  error: 3,
  warning: 2,
  info: 1,
};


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
      ruleId: issue.option ?? null,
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

  if (diagnostic.source === 'gcc') {
    return (
      GCC_RULE_TO_CANONICAL[
        diagnostic.ruleId
      ] ?? null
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


function createIssue(
  parsed: ParsedDiagnostic,
  id: string
): AnalysisIssue {
  return {
    id,
    filePath: parsed.location.filePath,
    line: parsed.location.line,
    column: parsed.location.column,
    severity: parsed.diagnostic.severity,
    message: parsed.diagnostic.message,
    ruleId: getCanonicalRuleId(
      parsed.diagnostic
    ),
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
  cppcheckDiagnostics: ParsedDiagnostic[]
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

    if (
      existing &&
      !existing.sources.includes(
        parsed.diagnostic.source
      )
    ) {
      addDiagnostic(existing, parsed);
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
    issues: [],
    sourceSnapshot,
  });

  try {
    const result = await invoke<AnalysisResult>(
      'analyze_file',
      {
        filePath,
      }
    );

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

    const gccOutput = cleanOutput(
      result.gcc_output
    );

    const cppcheckOutput = cleanOutput(
      result.cppcheck_output
    );

    const gccDiagnostics =
      parseGccDiagnostics(gccOutput);

    const cppcheckDiagnostics =
      parseCppcheckDiagnostics(
        result.cppcheck_issues ?? [],
        filePath
      );

    const issues = groupDiagnostics(
      gccDiagnostics,
      cppcheckDiagnostics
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