/** Proof & Batter tokens, for the studio's own surfaces (studio admin and workspace chrome). */
export const PB_TOKENS = {
  color: {
    ink: "#16130F",
    paper: "#FBFAF7",
    cream: "#F2EDE5",
    orange: "#E0611A", // large type and accents only
    orangeDark: "#B4470C", // small text and links
    line: "#DED6CA",
    muted: "#5E564C",
    danger: "#A3261B",
    success: "#2F6B3A",
  },
  font: {
    display: '"Fraunces", Georgia, "Times New Roman", serif',
    body: '"Manrope", system-ui, -apple-system, "Segoe UI", sans-serif',
  },
  radius: { sm: "6px", md: "10px", lg: "16px" },
  space: { 1: "4px", 2: "8px", 3: "12px", 4: "16px", 5: "24px", 6: "32px", 7: "48px", 8: "64px" },
  touchTarget: "44px",
} as const;
