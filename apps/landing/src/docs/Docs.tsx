import { useEffect, useState, type ReactNode } from "react";
import { useI18n, usePageMeta, type Lang } from "../i18n";
import { en, type Block, type DocsDict } from "../i18n/docs/en";
import { es } from "../i18n/docs/es";
import { ptBR } from "../i18n/docs/pt-BR";
import { SNIPPETS } from "./snippets";
import "../styles/docs.css";

const DOCS: Record<Lang, DocsDict> = { en, es, "pt-BR": ptBR };

/** `code`, **strong** and [links](https://...): all that the texts use. */
function Rich({ text }: { text: string }): ReactNode {
  return text.split(/(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\))/).map((part, i) => {
    if (part.startsWith("`")) return <code key={i}>{part.slice(1, -1)}</code>;
    if (part.startsWith("**"))
      return (
        <strong key={i}>
          <Rich text={part.slice(2, -2)} />
        </strong>
      );
    const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part);
    return link ? (
      <a key={i} href={link[2]}>
        {link[1]}
      </a>
    ) : (
      part
    );
  });
}

function Code({ t, label, text }: { t: DocsDict; label: string; text: string }) {
  const [done, setDone] = useState(false);
  const copy = () =>
    navigator.clipboard.writeText(text).then(
      () => (setDone(true), window.setTimeout(() => setDone(false), 2000)),
      () => {},
    );
  return (
    <figure className="docs-code">
      <figcaption>
        {label}
        <button type="button" onClick={copy}>
          {done ? t.copied : t.copy}
        </button>
      </figcaption>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard users need focus to scroll it */}
      <pre tabIndex={0}>
        <code>{text}</code>
      </pre>
    </figure>
  );
}

function Content({ t, block }: { t: DocsDict; block: Block }) {
  if (typeof block === "string")
    return (
      <p>
        <Rich text={block} />
      </p>
    );
  if ("note" in block)
    return (
      <p className="docs-note">
        <Rich text={block.note} />
      </p>
    );
  if ("code" in block) return <Code t={t} label={block.label} text={SNIPPETS[block.code]} />;
  if ("steps" in block)
    return (
      <ol>
        {block.steps.map((step) => (
          <li key={step}>
            <Rich text={step} />
          </li>
        ))}
      </ol>
    );
  if ("list" in block)
    return (
      <ul>
        {block.list.map((item) => (
          <li key={item}>
            <Rich text={item} />
          </li>
        ))}
      </ul>
    );
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard users need focus to scroll it
    <div className="docs-table" tabIndex={0}>
      <table>
        <thead>
          <tr>
            {block.head.map((name) => (
              <th key={name} scope="col">
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {block.rows.map((row) => (
            <tr key={row.join()}>
              {row.map((cell, i) => (
                <td key={i}>
                  <Rich text={cell} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The section at the top of the screen, for the table of contents. */
function useCurrent(): string | null {
  const [current, setCurrent] = useState<string | null>(null);
  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) =>
        entries.forEach((entry) => {
          if (entry.isIntersecting) setCurrent(entry.target.id);
        }),
      {
        rootMargin: "-90px 0px -70% 0px",
      },
    );
    document.querySelectorAll(".docs section").forEach((section) => {
      observer.observe(section);
    });
    return () => observer.disconnect();
  }, []);
  return current;
}

export default function Docs() {
  const { lang } = useI18n();
  const t = DOCS[lang];
  const current = useCurrent();
  usePageMeta(t);
  useEffect(() => {
    // The section did not exist yet when the browser looked for it, and it moves when the fonts arrive.
    const show = () => document.getElementById(location.hash.slice(1))?.scrollIntoView({ behavior: "instant" });
    show();
    void document.fonts.ready.then(show);
  }, []);
  const contents = t.groups.map((group) => (
    <div key={group.title}>
      <p>{group.title}</p>
      <ul>
        {group.sections.map(({ id, title }) => (
          <li key={id}>
            <a href={`#${id}`} aria-current={id === current ? "true" : undefined}>
              {title}
            </a>
          </li>
        ))}
      </ul>
    </div>
  ));
  return (
    <main id="main" className="container docs">
      <nav className="docs-contents" aria-label={t.contents}>
        {contents}
      </nav>
      <div className="docs-body">
        <h1>{t.title.split(" · ")[0]}</h1>
        <p className="lead">{t.intro}</p>
        <details className="docs-menu">
          <summary>{t.contents}</summary>
          {contents}
        </details>
        {t.groups
          .flatMap((group) => group.sections)
          .map(({ id, title, blocks }) => (
            <section key={id} id={id} aria-labelledby={`${id}-title`}>
              <h2 id={`${id}-title`}>
                <a href={`#${id}`}>{title}</a>
              </h2>
              {blocks.map((block, i) => (
                <Content key={i} t={t} block={block} />
              ))}
            </section>
          ))}
      </div>
    </main>
  );
}
