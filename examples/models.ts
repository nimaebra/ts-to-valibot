/**
 * Application user
 * @title User
 * @strict
 */
export interface User {
  /** @format uuid */
  id: string;
  /** @format email Invalid email address */
  email: string;
  /** @minimum 18 @integer */
  age: number;
  /** @default "member" */
  role?: 'admin' | 'member' | 'guest';
}

export type Notification =
  { type: 'email'; to: string; subject: string } | { type: 'sms'; phone: string };

export interface Category {
  name: string;
  children: Category[];
}
