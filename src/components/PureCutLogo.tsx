import React from "react";

interface PureCutLogoProps {
  className?: string;
}

/**
 * PureCut square app mark (P + play emblem), used for tab/app icons and collapsed sidebar.
 */
export const PureCutLogo: React.FC<PureCutLogoProps> = ({
  className = "w-8 h-8 rounded-xl",
}) => (
  <img
    src="/logo-mark.png"
    alt="PureCut by D4rk"
    draggable={false}
    className={`object-contain select-none ${className}`}
  />
);

/**
 * Full PureCut by D4rk wordmark that automatically switches between light and dark artwork.
 */
export const PureCutWordmark: React.FC<PureCutLogoProps> = ({
  className = "h-9 w-auto",
}) => (
  <>
    <img
      src="/logo-light.png"
      alt="PureCut by D4rk"
      draggable={false}
      className={`hidden light:block object-contain object-left select-none ${className}`}
    />
    <img
      src="/logo-dark.png"
      alt="PureCut by D4rk"
      draggable={false}
      className={`hidden dark:block object-contain object-left select-none ${className}`}
    />
  </>
);
