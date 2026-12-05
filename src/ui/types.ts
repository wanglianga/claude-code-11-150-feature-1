export type Tool = 'inspect' | 'brush' | 'eraser' | 'rect';

export type RightTab = 'inspect' | 'symmetry' | 'telemetry' | 'bench' | 'verify' | 'library';

export interface ToastMsg {
  id: number;
  kind: 'success' | 'error' | 'info';
  text: string;
}
