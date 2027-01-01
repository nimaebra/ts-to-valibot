/** Someone signed up */
export interface SignUp {
  readonly type: 'sign-up';
  userId: `user-${string}`;
  /** @format slug */
  workspace: string;
}

/** Someone joined or left a team */
export interface TeamChange {
  readonly type: 'join' | 'leave';
  /** @minItems 1 */
  userIds: Set<string>;
}

export type Event = SignUp | TeamChange;
