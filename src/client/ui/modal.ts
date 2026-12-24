export type ModalOptions = {
  title: string;
  message: string;
  deadline?: number;
  button?: string;
  onClick?: () => void;
};

export function initModal(page: HTMLElement) {
  const modal = document.querySelector<HTMLElement>("#modal")!;
  const title = modal.querySelector("#modal-title")!;
  const message = modal.querySelector("#modal-message")!;
  const countdown = modal.querySelector("#modal-countdown")!;
  const button = modal.querySelector("button")!;

  let timer: ReturnType<typeof setInterval> | undefined;
  let onClick: (() => void) | undefined;
  button.addEventListener("click", () => onClick?.());

  function startCountdown(deadline: number) {
    const tick = () => {
      const left = Math.ceil((deadline - performance.now()) / 1000);
      countdown.textContent = String(Math.max(0, left));
    };
    tick();
    timer = setInterval(tick, 200);
  }

  return {
    open(options: ModalOptions) {
      title.textContent = options.title;
      message.textContent = options.message;
      button.textContent = options.button ?? "";
      button.hidden = !options.button;
      onClick = options.onClick;
      clearInterval(timer);
      countdown.textContent = "";
      if (options.deadline !== undefined) startCountdown(options.deadline);
      page.inert = true;
      modal.hidden = false;
      void modal.offsetWidth;
      modal.classList.add("open");
      modal.focus();
    },
    close() {
      clearInterval(timer);
      page.inert = false;
      modal.classList.remove("open");
    },
  };
}
