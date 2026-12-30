interface GoogleId {
  initialize(options: { client_id: string; nonce: string; callback: (answer: { credential: string }) => void }): void;
  renderButton(parent: HTMLElement, options: Record<string, string | number>): void;
}
declare global {
  interface Window {
    google?: { accounts: { id: GoogleId } };
  }
}

let loading: Promise<GoogleId> | null = null;

function load(): Promise<GoogleId> {
  loading ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    const fail = () => {
      loading = null;
      reject(new Error("Google did not load"));
    };
    // A blocker can answer with an empty script, which loads and does nothing.
    script.onload = () => (window.google ? resolve(window.google.accounts.id) : fail());
    script.onerror = fail;
    document.head.append(script);
  });
  return loading;
}

/** Draws Google's own button. It gives a credential made for this nonce. */
export async function googleButton(
  parent: HTMLElement,
  { clientId, nonce, lang, onCredential }: { clientId: string; nonce: string; lang: string; onCredential: (credential: string) => void },
): Promise<void> {
  const id = await load();
  id.initialize({ client_id: clientId, nonce, callback: ({ credential }) => onCredential(credential) });
  parent.replaceChildren();
  id.renderButton(parent, { theme: "outline", size: "large", shape: "pill", text: "continue_with", locale: lang, width: 300 });
}
