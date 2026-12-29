// Preserve chapter bookmarks, sample selections and headings from the first release.
(() => {
  const previous = document.querySelector('a[data-chapter]')
  const home = ['#contents', '#contents-title', '#prep', '#spotlight'].includes(location.hash)
  if (previous || home) {
    const target = new URL(previous ? previous.href : 'web-client/index.html', location.href)
    target.search = location.search
    target.hash = location.hash
    location.replace(target.href)
    return
  }
  // Extracted copies need the filename. Pages can serve a directory directly.
  if (location.protocol === 'https:' || location.protocol === 'http:') {
    for (const link of document.querySelectorAll('a[href="web-client/index.html"]')) {
      link.setAttribute('href', 'web-client/')
    }
  }
})()
