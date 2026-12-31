import { useEffect, useRef, useState } from "react";
import { api, ApiFailure, type Profile } from "./api";
import { googleButton } from "./google";
import { Failure, Field, firstName, Form, Loaded, PinField, useAction, useLoad, useText } from "./ui";

type Enter = (profile: Profile) => void;

/** `/join#<token>`: the token is after the #, so the browser never sends it in a URL. */
export function Join({ token, onEnter }: { token: string; onEnter: Enter }) {
  const { t } = useText();
  const invitation = useLoad(() => api.invitation(token));
  const [pin, setPin] = useState("");
  const { busy, failure, run } = useAction();
  if (invitation.failure === "not_found" || invitation.failure === "invalid_request")
    return (
      <section className="card">
        <p>{t.joinGone}</p>
      </section>
    );
  return (
    <Loaded of={invitation}>
      {({ account, name, role }) => (
        <section className="card">
          <h1>{t.joinTitle(account.name)}</h1>
          <p>{t.joinIntro(name, t.roles[role])}</p>
          <Form onSubmit={() => void run(async () => onEnter(await api.accept(token, pin)))}>
            <PinField label={t.pin} value={pin} onChange={setPin} />
            <Failure code={failure === "invalid_request" ? "weak_pin" : failure} />
            <button type="submit" className="button" disabled={busy || pin.length < 6}>
              {t.join}
            </button>
          </Form>
        </section>
      )}
    </Loaded>
  );
}

export function SignIn({ onEnter }: { onEnter: Enter }) {
  const device = useLoad(api.device);
  const [other, setOther] = useState(false);
  // Without the list of people there is still Google. Whoever only has a PIN needs the list, so it can be asked for again.
  if (device.failure !== null)
    return (
      <>
        <Loaded of={device}>{() => null}</Loaded>
        <Google onEnter={onEnter} />
      </>
    );
  return (
    <Loaded of={device}>
      {(people) =>
        people.length > 0 && !other ? <Pin people={people} onEnter={onEnter} onOther={() => setOther(true)} /> : <Google onEnter={onEnter} />
      }
    </Loaded>
  );
}

function Pin({ people, onEnter, onOther }: { people: { id: string; name: string }[]; onEnter: Enter; onOther: () => void }) {
  const { t } = useText();
  const [person, setPerson] = useState(people.length === 1 ? people[0]! : null);
  const [pin, setPin] = useState("");
  const { busy, failure, run } = useAction();
  const enter = async () => {
    if (!(await run(async () => onEnter(await api.unlock(person!.id, pin))))) setPin("");
  };
  return (
    <section className="card">
      <h1>{person ? t.enterPin(firstName(person.name)) : t.whoIsIt}</h1>
      {person ? (
        <Form onSubmit={() => void enter()}>
          <PinField label={t.pin} value={pin} onChange={setPin} current autoFocus />
          <Failure code={failure} />
          <button type="submit" className="button" disabled={busy || pin.length < 6}>
            {t.enter}
          </button>
        </Form>
      ) : (
        <div className="people">
          {people.map((p) => (
            <button key={p.id} type="button" className="button button--quiet" onClick={() => setPerson(p)}>
              {p.name}
            </button>
          ))}
        </div>
      )}
      {person && people.length > 1 && (
        <button type="button" className="text" onClick={() => (setPerson(null), setPin(""))}>
          {t.whoIsIt}
        </button>
      )}
      <button type="button" className="text" onClick={onOther}>
        {t.otherAccount}
      </button>
    </section>
  );
}

function Google({ onEnter }: { onEnter: Enter }) {
  const { t, lang } = useText();
  const place = useRef<HTMLDivElement>(null);
  const [credential, setCredential] = useState<string | null>(null);
  const [business, setBusiness] = useState("");
  const [blocked, setBlocked] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const { busy, failure, setFailure, run } = useAction();

  const signingUp = credential !== null;
  useEffect(() => {
    // Another start would replace the nonce that the credential was made for.
    if (signingUp) return;
    let left = false;
    const send = async (answer: string) => {
      try {
        onEnter(await api.google(answer));
      } catch (error) {
        if (left) return;
        const code = error instanceof ApiFailure ? error.code : "other";
        if (code === "sign_up_required") setCredential(answer);
        else setFailure(code === "unauthorized" ? "other" : code);
      }
    };
    setBlocked(false);
    api.startGoogle().then(
      ({ client_id, nonce }) => {
        if (left || !place.current) return;
        return googleButton(place.current, { clientId: client_id, nonce, lang, onCredential: (answer) => void send(answer) }).catch(
          () => !left && setBlocked(true),
        );
      },
      (error: unknown) => !left && setFailure(error instanceof ApiFailure ? error.code : "other"),
    );
    return () => {
      left = true;
    };
  }, [lang, attempt, signingUp]);

  const signUp = async () => {
    try {
      onEnter(await api.google(credential!, business.trim()));
    } catch (error) {
      // The credential lasts a few minutes. The name stays for the next try.
      if (error instanceof ApiFailure && error.code === "unauthorized") setCredential(null);
      throw error;
    }
  };

  if (credential !== null) {
    return (
      <section className="card">
        <h1>{t.signUpTitle}</h1>
        <p>{t.signUpIntro}</p>
        <Form onSubmit={() => void run(signUp)}>
          <Field label={t.businessName} value={business} onChange={setBusiness} autoComplete="organization" />
          <Failure code={failure} />
          <button type="submit" className="button" disabled={busy || !business.trim()}>
            {t.createAccount}
          </button>
        </Form>
      </section>
    );
  }
  return (
    <section className="card">
      <h1>{t.welcome}</h1>
      <p>{t.signInIntro}</p>
      <div ref={place} className="google" />
      {blocked && (
        <p className="failure" role="alert">
          {t.googleFailed}
        </p>
      )}
      <Failure code={failure} />
      {(blocked || failure) && (
        <button type="button" className="text" onClick={() => (setFailure(null), setAttempt(attempt + 1))}>
          {t.retry}
        </button>
      )}
    </section>
  );
}
