import { writable } from 'svelte/store';
import { m } from '#lib/paraglide/messages.js';

type ConfirmState = {
  show: boolean;
  title?: string;
  message?: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
  resolve?: (v: boolean) => void;
};

const defaultState: ConfirmState = { show: false };

const { subscribe, set, update } = writable<ConfirmState>(defaultState);

export const confirmStore = { subscribe };

export function showConfirm(
  message: string,
  title: string = m.common_confirmation(),
  confirmText: string = m.common_confirm(),
  cancelText: string = m.common_cancel(),
  danger: boolean = false
): Promise<boolean> {
  return new Promise((resolve) => {
    set({ show: true, title, message, confirmText, cancelText, danger, resolve });
  });
}

export function resolveConfirm(value: boolean) {
  update((s) => {
    s.resolve?.(value);
    return { show: false };
  });
}
