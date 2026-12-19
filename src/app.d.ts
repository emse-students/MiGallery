import type { SessionUser } from '#lib/auth.ts';
import type { FirstPaint } from '#lib/first-paint.ts';

declare global {
  /** package.json version, injected by vite.config.ts `define`. */
  const __APP_VERSION__: string;

  namespace App {
    interface Locals {
      user?: SessionUser | null;
      [key: string]: unknown;
    }
    interface PageData {
      session?: {
        user?: {
          id_user: string;
          name: string;
          first_name?: string | null;
          last_name?: string | null;
          formation?: string | null;
          /** MiConnect's campus (`saint-etienne` or `gardanne`), NULL when it names none. */
          campus?: string | null;
          /** Face matching is on for them: enrolled, or holding photos (lot A6). */
          face_enrolled: boolean;
          photos_asset_id?: string | null;
          /** What the member may do anywhere: see `#lib/db/memberships.ts` `rightsOf`. */
          rights?: import('#lib/rights.ts').MemberRight[];
          role?: 'admin' | 'user';
          promo?: number | null;
        } | null;
        /** An admin is acting as `user`: the layout shows the banner that stops it. */
        impersonating?: boolean;
      } | null;
      /**
       * The faces waiting for the member's answer (the badge on "Mes photos" and its banner).
       * Refreshed by `invalidate('app:face-status')` after each answer.
       */
      faceToConfirm?: number;
      /** The member manages an association: the nav shows "Mon association". */
      managesAssociation?: boolean;
      /** Set by the root layout on every page: see `#lib/first-paint.ts`. */
      firstPaint: FirstPaint;
    }
  }
}

export {};
