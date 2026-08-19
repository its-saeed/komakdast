'use client';

import { useEffect, useMemo, useState } from 'react';
import { Command, RotateCcw } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import {
  INTERVIEW_SHORTCUT_DEFINITIONS,
  formatShortcut,
  getDefaultInterviewShortcutSettings,
  loadInterviewShortcutSettings,
  saveInterviewShortcutSettings,
  shortcutFromKeyboardEvent,
  type InterviewShortcutAction,
  type InterviewShortcutSettings,
} from '@/lib/interview-shortcuts';

const CATEGORIES = ['Interview actions', 'Answer overlay'] as const;

export function ShortcutSettings() {
  const [settings, setSettings] = useState<InterviewShortcutSettings>(() => (
    getDefaultInterviewShortcutSettings()
  ));
  const [recordingAction, setRecordingAction] = useState<InterviewShortcutAction | null>(null);

  useEffect(() => {
    setSettings(loadInterviewShortcutSettings());
  }, []);

  useEffect(() => {
    if (!recordingAction) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();

      if (event.key === 'Escape') {
        setRecordingAction(null);
        return;
      }

      const shortcut = shortcutFromKeyboardEvent(event);
      if (!shortcut) return;

      const duplicate = Object.entries(settings.bindings).find(([action, binding]) => (
        action !== recordingAction && binding === shortcut
      ));
      if (duplicate) {
        const definition = INTERVIEW_SHORTCUT_DEFINITIONS.find(item => item.action === duplicate[0]);
        toast.error('Shortcut already assigned', {
          description: definition ? `Used by ${definition.label}.` : undefined,
        });
        return;
      }

      const next = {
        ...settings,
        bindings: {
          ...settings.bindings,
          [recordingAction]: shortcut,
        },
      };
      setSettings(next);
      saveInterviewShortcutSettings(next);
      setRecordingAction(null);
      toast.success('Shortcut updated');
    };

    window.addEventListener('keydown', handleKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', handleKeyDown, { capture: true });
  }, [recordingAction, settings]);

  const groupedDefinitions = useMemo(() => Object.fromEntries(
    CATEGORIES.map(category => [
      category,
      INTERVIEW_SHORTCUT_DEFINITIONS.filter(definition => definition.category === category),
    ])
  ), []);

  const updateEnabled = (enabled: boolean) => {
    const next = { ...settings, enabled };
    setSettings(next);
    saveInterviewShortcutSettings(next);
  };

  const resetDefaults = () => {
    const next = getDefaultInterviewShortcutSettings();
    setSettings(next);
    saveInterviewShortcutSettings(next);
    setRecordingAction(null);
    toast.success('Default shortcuts restored');
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold text-slate-950">Shortcuts</h2>
        <p className="mt-1 max-w-2xl text-sm leading-6 text-slate-600">
          Control the copilot and answer overlay while another application is focused.
          Use at least two modifier keys so shortcuts are less likely to interrupt your IDE.
        </p>
      </div>

      <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex min-w-0 items-start gap-3">
          <div className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-blue-50 text-blue-700">
            <Command className="h-4 w-4" aria-hidden="true" />
          </div>
          <div>
            <div className="font-medium text-slate-900">Global interview shortcuts</div>
            <p className="mt-0.5 text-sm text-slate-600">
              Active while Komakdast is running, even when its main window is not focused.
            </p>
          </div>
        </div>
        <Switch
          checked={settings.enabled}
          onCheckedChange={updateEnabled}
          aria-label="Enable global interview shortcuts"
        />
      </div>

      {CATEGORIES.map(category => (
        <section key={category} aria-labelledby={`shortcut-${category.replaceAll(' ', '-').toLowerCase()}`}>
          <div className="mb-2 flex items-center justify-between gap-4">
            <h3
              id={`shortcut-${category.replaceAll(' ', '-').toLowerCase()}`}
              className="text-sm font-semibold text-slate-900"
            >
              {category}
            </h3>
          </div>
          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
            {groupedDefinitions[category].map((definition, index) => {
              const isRecording = recordingAction === definition.action;
              return (
                <div
                  key={definition.action}
                  className={`flex min-h-16 items-center justify-between gap-4 px-4 py-3 ${
                    index > 0 ? 'border-t border-slate-100' : ''
                  }`}
                >
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-slate-900">{definition.label}</div>
                    <p className="mt-0.5 text-xs leading-5 text-slate-500">{definition.description}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setRecordingAction(isRecording ? null : definition.action)}
                    disabled={!settings.enabled}
                    className={`inline-flex min-h-10 min-w-32 shrink-0 items-center justify-center rounded-lg border px-3 font-mono text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 ${
                      isRecording
                        ? 'border-blue-400 bg-blue-50 text-blue-700'
                        : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-slate-300 hover:bg-slate-100'
                    }`}
                    aria-label={`Change shortcut for ${definition.label}`}
                  >
                    {isRecording ? 'Press keys…' : formatShortcut(settings.bindings[definition.action])}
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      ))}

      <div className="flex items-center justify-between gap-4 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
        <p className="text-xs leading-5 text-slate-600">
          If another macOS application owns a shortcut, Komakdast will report that it could not register it.
        </p>
        <Button variant="outline" size="sm" className="shrink-0 gap-1.5" onClick={resetDefaults}>
          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          Reset defaults
        </Button>
      </div>
    </div>
  );
}
