(() => {
  const form = document.getElementById("episode-estimate");
  const chapters = document.getElementById("estimate-chapters");
  const minutes = document.getElementById("estimate-minutes");
  const result = document.getElementById("estimate-result");
  const youtubeLimit = 12 * 60;

  function estimate() {
    const chapterCount = chapters.valueAsNumber;
    const perChapter = minutes.valueAsNumber;
    if (!form.reportValidity()) return;

    const perVideo = Math.floor(youtubeLimit / perChapter);
    if (perVideo === 0) {
      result.textContent = "單章估計已超過 12 小時，需將該章拆段。";
      return;
    }
    const videoCount = Math.ceil(chapterCount / perVideo);
    const total = chapterCount * perChapter;
    const duration = total < 60 ? `${total} 分鐘` :
      `${Math.floor(total / 60)} 小時 ${total % 60} 分鐘`;
    const firstEnd = Math.min(chapterCount, perVideo);
    result.textContent = `全書約 ${duration}，估計分為 ${videoCount} 支。首支收錄第 1 至 ${firstEnd} 章。`;
  }

  form.addEventListener("submit", event => {
    event.preventDefault();
    estimate();
  });
  form.addEventListener("input", () => { result.textContent = ""; });
  document.getElementById("estimate-example").addEventListener("click", () => {
    chapters.value = 3;
    minutes.value = 5;
    estimate();
  });
})();
