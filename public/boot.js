// Runs even when the app itself cannot start (no signal, a blocked file): after a few seconds it says so, instead of
// leaving an endless spinner. app.js sets window.__novaBooted as soon as it runs.
(function () {
  setTimeout(function () {
    if (window.__novaBooted) return;
    var note = document.getElementById("bootNote");
    var button = document.getElementById("bootReload");
    if (note) note.hidden = false;
    if (button) {
      button.hidden = false;
      button.addEventListener("click", function () { location.reload(); });
    }
  }, 8000);
})();
