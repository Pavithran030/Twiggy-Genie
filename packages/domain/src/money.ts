import { MAX_BUDGET_PAISE } from "@twiggy/contracts";

/**
 * Convert INR rupees (user/API input) to exact integer paise.
 * Rejects NaN, Infinity, negative numbers, >2 decimal precision surprises, and overflow.
 */
export function rupeesToPaise(rupees: number): number {
  if (!Number.isFinite(rupees) || rupees < 0) {
    throw new Error(`Invalid rupee amount: ${String(rupees)}`);
  }
  const scaled = Math.round(rupees * 100);
  if (!Number.isSafeInteger(scaled) || scaled > MAX_BUDGET_PAISE) {
    throw new Error(`Amount out of safe bounds: ${String(rupees)}`);
  }
  return scaled;
}

/**
 * Strict positive rupees-to-paise conversion (e.g., budgets, prices).
 */
export function positiveRupeesToPaise(rupees: number): number {
  const paise = rupeesToPaise(rupees);
  if (paise <= 0) {
    throw new Error(`Amount must be greater than zero: ${String(rupees)}`);
  }
  return paise;
}

export function paiseToRupees(paise: number): number {
  if (!Number.isSafeInteger(paise)) {
    throw new Error(`Invalid integer paise amount: ${String(paise)}`);
  }
  return Number((paise / 100).toFixed(2));
}

export function formatRupees(paise: number): string {
  const sign = paise < 0 ? "-" : "";
  const abs = Math.abs(paise);
  const rupees = Math.floor(abs / 100);
  const rem = abs % 100;
  const formattedInt = rupees.toLocaleString("en-IN");
  if (rem === 0) return `${sign}₹${formattedInt}`;
  return `${sign}₹${formattedInt}.${String(rem).padStart(2, "0")}`;
}

export function multiplyPaise(unitPaise: number, quantity: number): number {
  if (!Number.isSafeInteger(unitPaise) || unitPaise < 0) {
    throw new Error(`Invalid unit price paise: ${String(unitPaise)}`);
  }
  if (!Number.isSafeInteger(quantity) || quantity <= 0) {
    throw new Error(`Invalid quantity: ${String(quantity)}`);
  }
  const total = unitPaise * quantity;
  if (!Number.isSafeInteger(total) || total > MAX_BUDGET_PAISE * 10) {
    throw new Error("Line total overflow");
  }
  return total;
}

export interface PricedLineInput {
  unitPricePaise: number;
  quantity: number;
}

export interface CalculatedTotals {
  subtotalPaise: number;
  deliveryFeePaise: number;
  taxesPaise: number;
  totalPaise: number;
}

/**
 * Simulated pricing baseline: delivery fee and taxes are explicitly ₹0
 * because the supplied dataset has no fee or tax rules.
 */
export function calculateCartTotals(items: readonly PricedLineInput[]): CalculatedTotals {
  let subtotalPaise = 0;
  for (const item of items) {
    const line = multiplyPaise(item.unitPricePaise, item.quantity);
    subtotalPaise += line;
    if (!Number.isSafeInteger(subtotalPaise) || subtotalPaise > MAX_BUDGET_PAISE * 10) {
      throw new Error("Cart total overflow");
    }
  }
  return {
    subtotalPaise,
    deliveryFeePaise: 0,
    taxesPaise: 0,
    totalPaise: subtotalPaise
  };
}
