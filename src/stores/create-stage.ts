import { create } from "zustand";

/** 1..4: the wizard step on screen; 5: the account exists. */
export type CreateStage = 1 | 2 | 3 | 4 | 5;

/**
 * Where the account creation wizard is, for the brand panel next to it (the panel lives in the
 * `(auth)` layout, the wizard in the page). Presentation only: no username, words or key here.
 */
const useCreateStage = create<{ stage: CreateStage; setStage: (stage: CreateStage) => void }>(
  (set) => ({ stage: 1, setStage: (stage) => set({ stage }) })
);

export default useCreateStage;
