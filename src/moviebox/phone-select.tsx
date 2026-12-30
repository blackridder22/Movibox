import type { ReactNode } from "react";

/**
 * The bar that takes the dock's place while rows are being picked on the phone, where nothing
 * can be hovered to show a row's checkbox. `children` are the keys that act on the picked rows.
 */
export function PhoneSelectBar({ onDone, children }: { onDone: () => void; children: ReactNode }) {
  return (
    <div className="phone-bar" role="toolbar" aria-label="Selection">
      <button type="button" className="phone-cap phone-bar-side" data-back-closes onClick={onDone}>
        Done
      </button>
      {children}
    </div>
  );
}
