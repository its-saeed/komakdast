'use client';

import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  AudioLines,
  Bot,
  Command,
  FileCheck2,
  FlaskConical,
  Info,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { invoke } from '@tauri-apps/api/core';
import { TranscriptSettings } from '@/components/TranscriptSettings';
import type { TranscriptModelProps } from '@/components/TranscriptSettings';
import { RecordingSettings } from '@/components/RecordingSettings';
import { PreferenceSettings } from '@/components/PreferenceSettings';
import { SummaryModelSettings } from '@/components/SummaryModelSettings';
import { InterviewSettings } from '@/components/InterviewSettings';
import { ShortcutSettings } from '@/components/ShortcutSettings';
import { BetaSettings } from '@/components/BetaSettings';
import { About } from '@/components/About';
import { useConfig } from '@/contexts/ConfigContext';

const SETTINGS_SECTIONS = [
  {
    value: 'copilot',
    label: 'Copilot',
    description: 'Roles and context',
    icon: Bot,
  },
  {
    value: 'ai',
    label: 'AI & Prompts',
    description: 'Models and instructions',
    icon: Sparkles,
  },
  {
    value: 'shortcuts',
    label: 'Shortcuts',
    description: 'Global interview controls',
    icon: Command,
  },
  {
    value: 'audio',
    label: 'Audio & Transcript',
    description: 'Listening and capture',
    icon: AudioLines,
  },
  {
    value: 'after-interview',
    label: 'After Interview',
    description: 'Recap and language',
    icon: FileCheck2,
  },
  {
    value: 'privacy',
    label: 'Privacy & Data',
    description: 'Storage and analytics',
    icon: ShieldCheck,
  },
  {
    value: 'advanced',
    label: 'Advanced',
    description: 'Experimental features',
    icon: FlaskConical,
  },
  {
    value: 'about',
    label: 'About',
    description: 'Version and project',
    icon: Info,
  },
] as const;

type SettingsSection = typeof SETTINGS_SECTIONS[number]['value'];

export default function SettingsPage() {
  const router = useRouter();
  const { transcriptModelConfig, setTranscriptModelConfig } = useConfig();
  const [activeSection, setActiveSection] = useState<SettingsSection>('copilot');

  useEffect(() => {
    const loadTranscriptConfig = async () => {
      try {
        const config = await invoke<TranscriptModelProps | null>('api_get_transcript_config');
        if (config) {
          setTranscriptModelConfig({
            provider: config.provider || 'localWhisper',
            model: config.model || 'large-v3',
            apiKey: config.apiKey || null,
          });
        }
      } catch (error) {
        console.error('Failed to load transcript config:', error);
      }
    };
    void loadTranscriptConfig();
  }, [setTranscriptModelConfig]);

  const renderSection = () => {
    switch (activeSection) {
      case 'copilot':
        return <InterviewSettings section="copilot" />;
      case 'ai':
        return <InterviewSettings section="ai" />;
      case 'shortcuts':
        return <ShortcutSettings />;
      case 'audio':
        return (
          <div className="space-y-8">
            <div>
              <h2 className="text-xl font-semibold text-slate-950">Audio & Transcript</h2>
              <p className="mt-1 max-w-2xl text-sm leading-6 text-slate-600">
                Configure what Komakdast listens to, how audio is captured, and how speech becomes text.
              </p>
            </div>
            <RecordingSettings />
            <div className="border-t border-slate-200 pt-8">
              <TranscriptSettings
                transcriptModelConfig={transcriptModelConfig}
                setTranscriptModelConfig={setTranscriptModelConfig}
              />
            </div>
          </div>
        );
      case 'after-interview':
        return <SummaryModelSettings section="recap" />;
      case 'privacy':
        return (
          <div className="space-y-6">
            <div>
              <h2 className="text-xl font-semibold text-slate-950">Privacy & Data</h2>
              <p className="mt-1 max-w-2xl text-sm leading-6 text-slate-600">
                Review notifications, local storage locations, and anonymous analytics preferences.
              </p>
            </div>
            <PreferenceSettings />
          </div>
        );
      case 'advanced':
        return (
          <div className="space-y-6">
            <div>
              <h2 className="text-xl font-semibold text-slate-950">Advanced</h2>
              <p className="mt-1 max-w-2xl text-sm leading-6 text-slate-600">
                Try experimental features that may change before they become part of the interview workflow.
              </p>
            </div>
            <BetaSettings />
          </div>
        );
      case 'about':
        return <About />;
    }
  };

  return (
    <div className="flex h-screen min-h-0 flex-col bg-slate-50">
      <a
        href="#settings-content"
        className="sr-only z-50 rounded-md bg-white px-3 py-2 text-sm font-medium text-blue-700 shadow focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:outline-none focus:ring-2 focus:ring-blue-500"
      >
        Skip settings navigation
      </a>
      <header className="shrink-0 border-b border-slate-200 bg-white">
        <div className="flex min-h-16 items-center gap-3 px-4 md:px-6">
          <button
            type="button"
            onClick={() => router.back()}
            className="inline-flex min-h-10 items-center gap-2 rounded-lg px-2.5 text-sm font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Back
          </button>
          <div className="h-5 w-px bg-slate-200" aria-hidden="true" />
          <div>
            <h1 className="text-lg font-semibold text-slate-950">Settings</h1>
            <p className="text-xs text-slate-500">Configure your live interview workspace</p>
          </div>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <aside className="shrink-0 border-b border-slate-200 bg-white md:w-60 md:border-b-0 md:border-r">
          <nav
            className="flex gap-1 overflow-x-auto p-2 md:h-full md:flex-col md:overflow-y-auto md:p-3"
            aria-label="Settings sections"
          >
            {SETTINGS_SECTIONS.map(section => {
              const Icon = section.icon;
              const active = activeSection === section.value;
              return (
                <button
                  key={section.value}
                  type="button"
                  onClick={() => setActiveSection(section.value)}
                  aria-current={active ? 'page' : undefined}
                  className={`group flex min-h-12 shrink-0 items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 md:w-full ${
                    active
                      ? 'bg-blue-50 text-blue-800'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-950'
                  }`}
                >
                  <Icon
                    className={`h-4 w-4 shrink-0 ${active ? 'text-blue-700' : 'text-slate-400 group-hover:text-slate-600'}`}
                    aria-hidden="true"
                  />
                  <span className="min-w-0">
                    <span className="block whitespace-nowrap text-sm font-medium">{section.label}</span>
                    <span className="hidden truncate text-xs text-slate-500 md:block">{section.description}</span>
                  </span>
                </button>
              );
            })}
          </nav>
        </aside>

        <div className="min-h-0 flex-1 overflow-y-auto">
          <main id="settings-content" key={activeSection} className="mx-auto w-full max-w-4xl p-4 pb-12 md:p-7 md:pb-16">
            {renderSection()}
          </main>
        </div>
      </div>
    </div>
  );
}
