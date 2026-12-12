const profile = 'https://github.com/vikassharma270907-alt';
const repository = `${profile}/skillledger`;

const projectLinks = [
  { label: 'Source', href: repository },
  { label: 'Docs', href: `${repository}#readme` },
  { label: 'Offline demo', href: 'https://neo4j-hackathon-six.vercel.app/' },
  { label: 'Demo guide', href: `${repository}/blob/main/SUBMISSION_PACK.md` },
  { label: 'Issues', href: `${repository}/issues` },
  { label: 'License', href: `${repository}/blob/main/LICENSE` },
];

const profileLinks = [
  { label: 'GitHub', href: profile },
  { label: 'LinkedIn', href: 'https://www.linkedin.com/in/vikas-sharma-97881737b/' },
  { label: 'HackerEarth', href: 'https://www.hackerearth.com/@beyond_nothing1212/' },
  { label: 'Codeforces', href: 'https://codeforces.com/profile/beyondnothing01' },
];

const linkStyle =
  'inline-flex min-h-7 items-center rounded-sm px-0.5 text-[var(--text-2)] underline decoration-[var(--line-strong)] underline-offset-4 hover:text-[var(--text-1)] hover:decoration-current pointer-coarse:min-h-11 pointer-coarse:min-w-11';

export function SiteFooter() {
  return (
    <footer className="border-t border-[var(--line)] bg-[var(--surface-1)]">
      <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-x-5 gap-y-1 px-4 py-2 text-xs lg:px-6">
        <nav aria-label="Project links" className="flex flex-wrap items-center gap-x-4">
          <span className="font-semibold text-[var(--text-1)]">SkillLedger</span>
          {projectLinks.map(({ label, href }) => (
            <a key={href} href={href} className={linkStyle}>{label}</a>
          ))}
        </nav>
        <nav aria-label="Vikas Sharma profiles" className="flex flex-wrap items-center gap-x-3">
          <span className="font-medium text-[var(--text-1)]">Vikas Sharma</span>
          {profileLinks.map(({ label, href }) => (
            <a key={href} href={href} className={linkStyle}>{label}</a>
          ))}
        </nav>
      </div>
    </footer>
  );
}
