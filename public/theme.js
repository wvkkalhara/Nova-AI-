// Runs before the page draws, so a light or dark choice does not flash. Classic script: the page has no inline code.
(function () {
  try {
    var t = localStorage.getItem("nova-theme");
    if (t === "light" || t === "dark") document.documentElement.dataset.theme = t;
  } catch (e) { /* storage blocked: automatic */ }
})();
