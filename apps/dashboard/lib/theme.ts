/** Where this browser keeps its light or dark choice. */
export const THEME_KEY = "pb-theme";

/** Runs before the page is drawn, so a dark page never flashes light. */
export const THEME_SCRIPT = `try{if(localStorage.getItem("${THEME_KEY}")==="dark")document.documentElement.dataset.theme="dark"}catch(e){}`;
