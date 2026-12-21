// The Pose lock of a rig editor tab (spec §1); see src/app/lock.ts.
import { useLock } from '../app/lock';
import { setPoseLockToken } from './project';

export { HEARTBEAT_MS, type LockState } from '../app/lock';

export function usePoseLock(pose: { characterId: string; poseId: string } | undefined) {
  return useLock('pose', pose ? `${pose.characterId}/${pose.poseId}` : null, setPoseLockToken);
}
