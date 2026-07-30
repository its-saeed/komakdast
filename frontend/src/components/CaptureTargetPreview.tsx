'use client';

import { ScreenShare, Loader2, AlertTriangle, RefreshCcw } from 'lucide-react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useCaptureTargetPreview, NO_CAPTURE_TARGET } from '@/hooks/useCaptureTargetPreview';

// Live preview of the current screenshot capture target, sitting side-by-side with
// RepoStatusStrip in the main window's fixed bottom row - lets the user confirm what
// the Camera button will actually capture, and change it mid-session (the Camera
// button reads the same shared defaultCaptureTargetId, so it stays in sync automatically).
export function CaptureTargetPreview() {
  const {
    targets,
    status,
    imageBase64,
    errorMessage,
    currentTitle,
    defaultCaptureTargetId,
    loadTargets,
    selectTarget,
  } = useCaptureTargetPreview();

  const targetPicker = (label: string) => (
    <Select
      value={defaultCaptureTargetId ?? NO_CAPTURE_TARGET}
      onValueChange={selectTarget}
      onOpenChange={(open) => open && loadTargets()}
    >
      <SelectTrigger className="h-6 w-auto gap-1 border-none shadow-none px-1.5 text-xs text-gray-400 hover:text-gray-600 focus:ring-0 [&>span]:line-clamp-1">
        <RefreshCcw className="w-3 h-3 flex-shrink-0" />
        <SelectValue placeholder={label}>{label}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NO_CAPTURE_TARGET}>No preview</SelectItem>
        {targets.map((target) => (
          <SelectItem key={target.id} value={target.id}>{target.title}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  );

  return (
    <div className="w-80 flex-shrink-0 bg-white border border-gray-200 rounded-lg shadow-sm px-3 py-2.5 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-gray-500 uppercase tracking-wide">
          Capture Preview
        </span>
        {status !== 'no-target' && targetPicker('Change')}
      </div>

      {status === 'no-target' ? (
        <Select
          value={NO_CAPTURE_TARGET}
          onValueChange={selectTarget}
          onOpenChange={(open) => open && loadTargets()}
        >
          <SelectTrigger className="h-24 w-full flex-col justify-center gap-1.5 rounded-md border border-dashed border-gray-300 bg-gray-50 text-gray-400 hover:border-gray-400 hover:text-gray-600 focus:ring-0">
            <ScreenShare className="w-5 h-5" />
            <SelectValue placeholder="Choose window to preview" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NO_CAPTURE_TARGET}>No preview</SelectItem>
            {targets.map((target) => (
              <SelectItem key={target.id} value={target.id}>{target.title}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <>
          <div className="relative w-full h-24 rounded-md overflow-hidden bg-gray-100 border border-gray-200 flex items-center justify-center">
            {status === 'loading' && <Loader2 className="w-5 h-5 animate-spin text-gray-400" />}
            {status === 'live' && imageBase64 && (
              <>
                <img
                  src={`data:image/jpeg;base64,${imageBase64}`}
                  alt="Capture target preview"
                  className="w-full h-full object-contain"
                />
                <span className="absolute top-1 left-1 flex items-center gap-1 bg-black/60 text-white text-[10px] leading-none px-1.5 py-0.5 rounded-full">
                  <span className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse" />
                  LIVE
                </span>
              </>
            )}
            {status === 'error' && <AlertTriangle className="w-5 h-5 text-amber-500" />}
          </div>

          <p className="truncate text-xs text-gray-700" title={currentTitle ?? undefined}>
            {currentTitle ?? 'Preview'}
          </p>
          {status === 'error' && (
            <p className="truncate text-[11px] text-red-600" title={errorMessage ?? undefined}>
              {errorMessage ?? 'Capture failed'}
            </p>
          )}
        </>
      )}
    </div>
  );
}
