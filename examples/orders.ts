import type { User } from './models';

export enum Currency {
  Euro = 'EUR',
  Dollar = 'USD',
}

export interface Order {
  id: bigint;
  customer: Pick<User, 'id' | 'email'>;
  currency: Currency;
  /** @minItems 1 Add at least one item */
  items: readonly OrderItem[];
  placedAt: Date | null;
}

export interface OrderItem {
  sku: string;
  /** @minimum 1 @integer */
  quantity: number;
  discount?: [amount: number, code?: string];
}
