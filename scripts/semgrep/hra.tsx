// Тесты своих правил Semgrep для интерфейса.
export function Bad({ html }: { html: string }) {
  // ruleid: hra-react-raw-html
  return <div dangerouslySetInnerHTML={{ __html: html }} />
}

export function Ok({ text }: { text: string }) {
  // ok: hra-react-raw-html
  return <div>{text}</div>
}

export function run(code: string, el: HTMLElement) {
  // ruleid: hra-js-eval
  eval(code)
  // ruleid: hra-js-eval
  new Function(code)
  // ruleid: hra-react-raw-html
  el.innerHTML = code
  // ok: hra-react-raw-html
  el.textContent = code
}
