import type { ReactNode } from 'react';
import { buildSent } from './wiki-build-text.js';

/** The callout a build dialog leads with once Curator has the build: started or queued, and that
 *  closing is safe, then how it stands (`children`). */
export function BuildSent(props: { queued: boolean; children?: ReactNode }) {
  return <div className="vp-callout vp-callout--ok" role="status">
    <p><strong>{buildSent(props.queued)}</strong></p>
    {props.children !== undefined && <p>{props.children}</p>}
  </div>;
}
