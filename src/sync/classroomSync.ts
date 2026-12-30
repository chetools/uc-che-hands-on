/**
 * Classroom sync seam (LOCK-002, sequenced): pure interface + no-op local
 * adapter only. Student feel comes first; the teacher panel, leaderboard,
 * and live multi-device sync connect through this interface later.
 * No network, no backend, no student PII — pseudonyms only.
 */

export interface ClassroomSync {
  /** Register the student's chosen pseudonym locally. */
  join(pseudonym: string): void;
  /** Report a finished run's time-in-spec score for a unit. */
  reportScore(unit: number, score: number): void;
  /** Subscribe to teacher-fired disturbances. Returns an unsubscribe fn. */
  onDisturbance(callback: (disturbance: unknown) => void): () => void;
  /** Release any resources held by the adapter. */
  dispose(): void;
}

/** Local-only adapter: remembers the pseudonym, drops everything else. */
export function createLocalSync(): ClassroomSync {
  let pseudonym = "";
  return {
    join(name: string): void {
      pseudonym = name.trim().slice(0, 24);
    },
    reportScore(_unit: number, _score: number): void {
      // No-op until the leaderboard connects. Pseudonym stays local.
      void pseudonym;
    },
    onDisturbance(_callback: (disturbance: unknown) => void): () => void {
      // No teacher channel yet; disturbances are seeded in the solver.
      return () => {};
    },
    dispose(): void {
      pseudonym = "";
    },
  };
}
