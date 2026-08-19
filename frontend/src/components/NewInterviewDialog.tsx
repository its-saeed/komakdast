import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { FileText, Plus, Upload, X } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from './ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { Textarea } from './ui/textarea';
import { Label } from './ui/label';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { useInterviewSession } from '@/contexts/InterviewSessionContext';

interface InterviewRole {
  id: string;
  name: string;
  description: string;
}

interface CaptureTarget {
  id: string;
  title: string;
  kind: 'window' | 'monitor';
}

interface NewInterviewDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onStart: () => void | Promise<void>;
}

const NO_CAPTURE_TARGET = '__none__';
const MAX_SESSION_CONTEXT_CHARS = 8_000;
const MAX_CONTEXT_FILE_BYTES = 64 * 1024;

export function NewInterviewDialog({ open, onOpenChange, onStart }: NewInterviewDialogProps) {
  const { startSession } = useInterviewSession();

  const [roles, setRoles] = useState<InterviewRole[]>([]);
  const [selectedRoleId, setSelectedRoleId] = useState<string>('');
  const [isCreatingRole, setIsCreatingRole] = useState(false);
  const [newRoleName, setNewRoleName] = useState('');
  const [newRoleDescription, setNewRoleDescription] = useState('');
  const [roleCreationError, setRoleCreationError] = useState<string | null>(null);
  const [creatingRole, setCreatingRole] = useState(false);
  const [sessionContext, setSessionContext] = useState('');
  const [contextFileName, setContextFileName] = useState<string | null>(null);
  const [contextFileError, setContextFileError] = useState<string | null>(null);
  const [captureTargets, setCaptureTargets] = useState<CaptureTarget[]>([]);
  const [selectedCaptureTargetId, setSelectedCaptureTargetId] = useState<string>(NO_CAPTURE_TARGET);
  const [loading, setLoading] = useState(false);
  const [starting, setStarting] = useState(false);
  const [hasScreenRecordingPermission, setHasScreenRecordingPermission] = useState(true);
  const contextFileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;

    setLoading(true);
    setIsCreatingRole(false);
    setNewRoleName('');
    setNewRoleDescription('');
    setRoleCreationError(null);
    setSessionContext('');
    setContextFileName(null);
    setContextFileError(null);
    setSelectedCaptureTargetId(NO_CAPTURE_TARGET);

    Promise.all([
      invoke<InterviewRole[]>('api_list_interview_roles'),
      invoke<CaptureTarget[]>('list_capture_targets').catch(() => []),
      invoke<boolean>('check_screen_recording_permission').catch(() => true),
    ])
      .then(([rolesResult, targetsResult, permissionResult]) => {
        setRoles(rolesResult);
        setSelectedRoleId(rolesResult[0]?.id ?? '');
        setCaptureTargets(targetsResult);
        setHasScreenRecordingPermission(permissionResult);
      })
      .catch((error) => {
        console.error('Failed to load New Interview setup data:', error);
      })
      .finally(() => setLoading(false));
  }, [open]);

  const selectedRole = roles.find((r) => r.id === selectedRoleId);

  const handleCreateRole = async () => {
    const name = newRoleName.trim();
    const description = newRoleDescription.trim();
    if (!name || !description) {
      setRoleCreationError('Enter both a role name and its interview instructions.');
      return;
    }

    setCreatingRole(true);
    setRoleCreationError(null);
    try {
      const createdRole = await invoke<InterviewRole>('api_create_interview_role', {
        name,
        description,
      });
      setRoles(currentRoles => [...currentRoles, createdRole]);
      setSelectedRoleId(createdRole.id);
      setIsCreatingRole(false);
      setNewRoleName('');
      setNewRoleDescription('');
    } catch (error) {
      console.error('Failed to create interview role:', error);
      setRoleCreationError(error instanceof Error ? error.message : String(error));
    } finally {
      setCreatingRole(false);
    }
  };

  const handleContextFile = async (file: File | undefined) => {
    if (!file) return;

    if (contextFileInputRef.current) contextFileInputRef.current.value = '';
    setContextFileError(null);
    if (!file.name.toLowerCase().endsWith('.md')) {
      setContextFileError('Choose a Markdown file with the .md extension.');
      return;
    }
    if (file.size > MAX_CONTEXT_FILE_BYTES) {
      setContextFileError('The Markdown file must be smaller than 64 KB.');
      return;
    }

    try {
      const content = await file.text();
      const characterCount = Array.from(content).length;
      if (characterCount > MAX_SESSION_CONTEXT_CHARS) {
        setContextFileError('The guideline must be 8,000 characters or fewer.');
        return;
      }
      if (!content.trim()) {
        setContextFileError('The selected Markdown file is empty.');
        return;
      }

      setSessionContext(content);
      setContextFileName(file.name);
    } catch {
      setContextFileError('Komakdast could not read this Markdown file.');
    }
  };

  const clearContextFile = () => {
    setContextFileName(null);
    setContextFileError(null);
    setSessionContext('');
  };

  const handleStart = async () => {
    setStarting(true);
    try {
      startSession({
        rolePrompt: selectedRole?.description ?? null,
        sessionContext: sessionContext.trim() || null,
        defaultCaptureTargetId:
          selectedCaptureTargetId === NO_CAPTURE_TARGET ? null : selectedCaptureTargetId,
      });
      await onStart();
      onOpenChange(false);
    } finally {
      setStarting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-[480px]">
        <DialogHeader>
          <DialogTitle>New Interview</DialogTitle>
        </DialogHeader>

        {loading ? (
          <div className="py-8 text-center text-sm text-gray-500">Loading...</div>
        ) : (
          <div className="space-y-4 py-2">
            <div>
              <Label className="block text-sm font-medium text-gray-700 mb-1">Role</Label>
              <div className="flex items-center gap-2">
                <Select value={selectedRoleId} onValueChange={setSelectedRoleId}>
                  <SelectTrigger className="min-w-0 flex-1">
                    <SelectValue placeholder="Select a role" />
                  </SelectTrigger>
                  <SelectContent>
                    {roles.map((role) => (
                      <SelectItem key={role.id} value={role.id}>{role.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  type="button"
                  variant="outline"
                  className="shrink-0 gap-1.5"
                  aria-expanded={isCreatingRole}
                  onClick={() => {
                    setIsCreatingRole(current => !current);
                    setRoleCreationError(null);
                  }}
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  New role
                </Button>
              </div>
              {isCreatingRole && (
                <form
                  className="mt-2 space-y-2.5 rounded-lg border border-slate-200 bg-slate-50 p-3"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void handleCreateRole();
                  }}
                >
                  <div>
                    <Label htmlFor="new-role-name" className="mb-1 block text-xs font-medium text-slate-700">
                      Role name
                    </Label>
                    <Input
                      id="new-role-name"
                      value={newRoleName}
                      onChange={(event) => {
                        setNewRoleName(event.target.value);
                        setRoleCreationError(null);
                      }}
                      maxLength={80}
                      placeholder="e.g. Senior backend engineer"
                      autoFocus
                      disabled={creatingRole}
                    />
                  </div>
                  <div>
                    <Label htmlFor="new-role-description" className="mb-1 block text-xs font-medium text-slate-700">
                      Interview instructions
                    </Label>
                    <Textarea
                      id="new-role-description"
                      value={newRoleDescription}
                      onChange={(event) => {
                        setNewRoleDescription(event.target.value);
                        setRoleCreationError(null);
                      }}
                      rows={2}
                      maxLength={2_000}
                      placeholder="Describe the role, seniority, domain, and preferred answer style."
                      disabled={creatingRole}
                    />
                  </div>
                  {roleCreationError && (
                    <p role="alert" className="text-xs text-red-600">{roleCreationError}</p>
                  )}
                  <div className="flex justify-end gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={creatingRole}
                      onClick={() => {
                        setIsCreatingRole(false);
                        setRoleCreationError(null);
                      }}
                    >
                      Cancel
                    </Button>
                    <Button type="submit" size="sm" disabled={creatingRole}>
                      {creatingRole ? 'Creating…' : 'Create role'}
                    </Button>
                  </div>
                </form>
              )}
              {selectedRole && (
                <p className="text-xs text-gray-500 mt-1">{selectedRole.description}</p>
              )}
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between gap-3">
                <Label htmlFor="interview-context" className="text-sm font-medium text-gray-700">
                  Interview guidelines (optional)
                </Label>
                <input
                  ref={contextFileInputRef}
                  type="file"
                  accept=".md,text/markdown"
                  className="sr-only"
                  onChange={(event) => void handleContextFile(event.target.files?.[0])}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 gap-1.5 px-2 text-xs"
                  onClick={() => contextFileInputRef.current?.click()}
                >
                  <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                  Upload .md
                </Button>
              </div>
              {contextFileName && (
                <div className="mb-2 flex items-center gap-2 rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs text-blue-800">
                  <FileText className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate">{contextFileName}</span>
                  <button
                    type="button"
                    onClick={clearContextFile}
                    className="grid h-5 w-5 shrink-0 place-items-center rounded text-blue-700 hover:bg-blue-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                    aria-label={`Remove ${contextFileName}`}
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              )}
              <Textarea
                id="interview-context"
                value={sessionContext}
                onChange={(event) => {
                  setSessionContext(event.target.value);
                  setContextFileError(null);
                }}
                maxLength={MAX_SESSION_CONTEXT_CHARS}
                rows={4}
                placeholder="Paste guidelines, a job description, or upload a Markdown file."
                aria-describedby="interview-context-help interview-context-error"
              />
              <div className="mt-1 flex items-start justify-between gap-3 text-xs">
                <p id="interview-context-help" className="text-gray-500">
                  Markdown headings and lists are preserved for the AI.
                </p>
                <span className="shrink-0 tabular-nums text-gray-400">
                  {Array.from(sessionContext).length.toLocaleString()} / 8,000
                </span>
              </div>
              {contextFileError && (
                <p id="interview-context-error" role="alert" className="mt-1 text-xs text-red-600">
                  {contextFileError}
                </p>
              )}
            </div>

            <div>
              <Label className="block text-sm font-medium text-gray-700 mb-1">
                Default screenshot window (optional)
              </Label>
              <Select value={selectedCaptureTargetId} onValueChange={setSelectedCaptureTargetId}>
                <SelectTrigger>
                  <SelectValue placeholder="No default - pick each time" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_CAPTURE_TARGET}>No default - pick each time</SelectItem>
                  {captureTargets.map((target) => (
                    <SelectItem key={target.id} value={target.id}>{target.title}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-gray-500 mt-1">
                The Camera button will capture this window immediately by default.
              </p>
              {!hasScreenRecordingPermission && (
                <p className="text-xs text-amber-700 mt-1">
                  Screen Recording permission isn't granted, so this list may be missing windows.
                  Grant it in System Settings, then restart Komakdast.
                </p>
              )}
            </div>
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={starting}>
            Cancel
          </Button>
          <Button onClick={handleStart} disabled={loading || starting || !selectedRoleId}>
            {starting ? 'Starting...' : 'Start Interview'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
