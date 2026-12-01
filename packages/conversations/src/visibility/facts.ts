import type { MaterialEvidence } from '@accomplice/properties';
import type { Neighborhood, Structure } from '../units/partition.js';

/** The full bundle gates the effect; only designated witnesses explain it. */
export type ProofMaterial = MaterialEvidence & { disclose?: boolean };
export type Proof = ProofMaterial[][];
export interface Edge {
  id: string;
  left: string[];
  right: string[];
  proof: Proof;
}
export interface MessageFact extends Structure {
  part: string | null;
  deletion: 'none' | 'explicit' | 'inferred';
  version: number;
}
export interface SupportFact {
  metadata?: true;
  ref: string;
  sourceId: string;
  placeId: string | null;
  viewer: string;
  version: number;
  deletion: 'none';
}
export type VisibleFact = MessageFact | SupportFact;
export interface Gate {
  sourceId: string;
  held: boolean;
  validFrom: number | null;
  validUntil: number | null;
}
export interface GateReading extends Gate {
  open: boolean;
}

/** Historical replay basis at a committed position, never a read permission grant. */
export type ModelCut = {
  id: string;
  cohort: string[];
  proof: Proof;
};

export interface ReplayBasis {
  modelCuts?: ModelCut[];
  messages: MessageFact[];
  proofs: SupportFact[];
  neighborhoods: [string, Neighborhood][];
  edges: Edge[];
  proofRefs: string[];
  access: [string, boolean][];
  gates: Gate[];
  priorTime: number;
  unreadSinceLastTransition: boolean;
}
export interface Access {
  key: string;
  viewer: string;
  visible: boolean;
}
export interface Delta {
  cutVersion?: 1;
  modelCuts?: ModelCut[];
  withdrawnCuts?: string[];
  facts?: MessageFact[];
  proofs?: SupportFact[];
  removedProofs?: string[];
  tuning?: { key: string; value: Neighborhood };
  opened?: Edge[];
  closed?: string[];
  gates?: Gate[];
  gateReadings?: GateReading[];
  access?: Access[];
}
