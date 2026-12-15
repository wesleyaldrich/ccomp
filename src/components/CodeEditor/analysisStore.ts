import { create } from 'zustand';


export type AnalysisSeverity = 'error' | 'warning' | 'info';


export type AnalysisSource = 'gcc' | 'cppcheck';


export interface AnalysisDiagnostic {
  id: string;
  source: AnalysisSource;
  ruleId: string | null;
  severity: AnalysisSeverity;
  message: string;
  raw: string;
}


export interface AnalysisIssue {
  id: string;
  filePath: string;
  line: number;
  column: number;
  severity: AnalysisSeverity;
  message: string;
  ruleId: string | null;
  sources: AnalysisSource[];
  diagnostics: AnalysisDiagnostic[];
}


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

export interface FileAnalysis {
  fileId: string;
  filePath: string;
  status: 'running' | 'done' | 'failed';
  success: boolean;
  exitCode: number | null;
  gccOutput: string;
  cppcheckOutput: string;
  cppcheckExitCode: number | null;
  cppcheckSuccess: boolean;
  cppcheckIssues?: CppcheckIssue[];
  issues: AnalysisIssue[];
  sourceSnapshot: string;
}


interface AnalysisStore {
  results: Record<string, FileAnalysis>;
  setResult: (result: FileAnalysis) => void;
}


export const useAnalysisStore = create<AnalysisStore>((set) => ({
  results: {},


  setResult: (result) =>
    set((state) => ({
      results: {
        ...state.results,
        [result.fileId]: result,
      },
    })),
}));