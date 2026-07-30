import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from './ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { Textarea } from './ui/textarea';
import { Label } from './ui/label';
import { Button } from './ui/button';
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

export function NewInterviewDialog({ open, onOpenChange, onStart }: NewInterviewDialogProps) {
  const { startSession } = useInterviewSession();

  const [roles, setRoles] = useState<InterviewRole[]>([]);
  const [selectedRoleId, setSelectedRoleId] = useState<string>('');
  const [sessionContext, setSessionContext] = useState('');
  const [captureTargets, setCaptureTargets] = useState<CaptureTarget[]>([]);
  const [selectedCaptureTargetId, setSelectedCaptureTargetId] = useState<string>(NO_CAPTURE_TARGET);
  const [loading, setLoading] = useState(false);
  const [starting, setStarting] = useState(false);
  const [hasScreenRecordingPermission, setHasScreenRecordingPermission] = useState(true);

  useEffect(() => {
    if (!open) return;

    setLoading(true);
    setSessionContext('');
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
      <DialogContent className="sm:max-w-[480px]">
        <DialogHeader>
          <DialogTitle>New Interview</DialogTitle>
        </DialogHeader>

        {loading ? (
          <div className="py-8 text-center text-sm text-gray-500">Loading...</div>
        ) : (
          <div className="space-y-4 py-2">
            <div>
              <Label className="block text-sm font-medium text-gray-700 mb-1">Role</Label>
              <Select value={selectedRoleId} onValueChange={setSelectedRoleId}>
                <SelectTrigger>
                  <SelectValue placeholder="Select a role" />
                </SelectTrigger>
                <SelectContent>
                  {roles.map((role) => (
                    <SelectItem key={role.id} value={role.id}>{role.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {selectedRole && (
                <p className="text-xs text-gray-500 mt-1">{selectedRole.description}</p>
              )}
            </div>

            <div>
              <Label className="block text-sm font-medium text-gray-700 mb-1">
                Additional context (optional)
              </Label>
              <Textarea
                value={sessionContext}
                onChange={(e) => setSessionContext(e.target.value)}
                rows={3}
                placeholder="e.g. company/job description for this specific interview"
              />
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
                  Grant it in System Settings, then restart Meetily.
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
