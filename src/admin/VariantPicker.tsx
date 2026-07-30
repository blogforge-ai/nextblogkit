'use client';

import React from 'react';
import { LISTING_VARIANTS, POST_VARIANTS, type ListingVariant, type PostVariant } from '../lib/types';

/**
 * Task 4 — the Appearance picker. Two groups of CSS-drawn wireframe
 * thumbnails (`THUMBS` below), one tile per variant, thirteen tiles total
 * (`LISTING_VARIANTS.length + POST_VARIANTS.length`). Each tile is a real
 * `<button type="button">` — not a clickable `<div>` — so it's keyboard-
 * reachable and has an accessible name (the variant label) without any
 * extra `aria-*` plumbing.
 */

const Bar = ({ w = '100%', h = 5, o = 1 }: { w?: string | number; h?: number; o?: number }) => (
  <span className="nbp-vt-bar" style={{ width: w, height: h, opacity: o }} />
);
const Img = ({ w = '100%', h = 18 }: { w?: string | number; h?: number }) => (
  <span className="nbp-vt-img" style={{ width: w, height: h }} />
);
const Row = ({ children }: { children: React.ReactNode }) => <span className="nbp-vt-row">{children}</span>;
const Col = ({ children, flex = 1 }: { children: React.ReactNode; flex?: number }) => (
  <span className="nbp-vt-col" style={{ flex }}>{children}</span>
);

/**
 * One wireframe per variant, keyed by variant name — except the post-page
 * `minimal`, which collides with the listing-page `minimal` key and is
 * therefore stored as `minimalPost`. Resolved back to the real variant name
 * (`minimal`) at render time in `renderThumb`, so `data-variant` on the
 * post tile is still `"minimal"` — the value Task 5/the settings object
 * actually stores.
 */
const THUMBS: Record<string, React.ReactNode> = {
  grid: <><Row><Col><Img /><Bar /></Col><Col><Img /><Bar /></Col><Col><Img /><Bar /></Col></Row><Row><Col><Img h={14} /></Col><Col><Img h={14} /></Col><Col><Img h={14} /></Col></Row></>,
  list: <><Row><Img w="36%" h={14} /><Col><Bar h={6} /><Bar w="60%" /></Col></Row><Row><Img w="36%" h={14} /><Col><Bar h={6} /><Bar w="60%" /></Col></Row></>,
  magazine: <><Img h={22} /><Bar w="70%" h={6} /><Row><Col><Img h={10} /></Col><Col><Img h={10} /></Col><Col><Img h={10} /></Col></Row></>,
  minimal: <><Bar w="80%" h={7} /><Bar w="26%" o={0.5} /><Bar w="64%" h={7} /><Bar w="26%" o={0.5} /><Bar w="72%" h={7} /></>,
  masonry: <Row><Col><Img h={22} /><Img h={12} /></Col><Col><Img h={12} /><Img h={22} /></Col><Col><Img h={17} /><Img h={14} /></Col></Row>,
  split: <><Row><Img w="42%" h={16} /><Col><Bar h={6} /><Bar w="70%" /></Col></Row><Row><Col><Bar h={6} /><Bar w="70%" /></Col><Img w="42%" h={16} /></Row></>,
  newspaper: <Row><Col flex={1.5}><Bar h={7} /><Img h={16} /><Bar /></Col><Col><Bar h={6} /><Bar /><Bar w="80%" /></Col><Col><Bar h={6} /><Bar w="70%" /></Col></Row>,
  mosaic: <><Row><Col flex={2}><Img h={24} /></Col><Col><Img h={11} /><Img h={11} /></Col></Row><Row><Col><Img h={12} /></Col><Col><Img h={12} /></Col><Col flex={1.5}><Img h={12} /></Col></Row></>,
  timeline: <Row><span className="nbp-vt-rail" /><Col><Bar w="25%" o={0.5} /><Bar w="85%" h={6} /><Bar w="25%" o={0.5} /><Bar w="68%" h={6} /></Col></Row>,
  classic: <><Bar w="70%" h={7} /><Img h={16} /><Row><Col flex={2.6}><Bar /><Bar /><Bar w="85%" /></Col><Col><Bar o={0.6} /><Bar w="80%" o={0.6} /></Col></Row></>,
  centered: <><Bar w="60%" h={7} /><Img w="70%" h={14} /><Bar w="70%" /><Bar w="70%" /><Bar w="60%" /></>,
  'split-header': <><Row><Col><Bar h={8} /><Bar w="75%" h={8} /></Col><Img w="44%" h={18} /></Row><Bar /><Bar w="88%" /></>,
  minimalPost: <><Bar w="64%" h={7} /><Bar w="26%" o={0.5} /><Bar /><Bar /><Bar w="80%" /></>,
};

/** Human label shown under each thumb — also the tile's accessible name. */
const LABELS: Record<string, string> = {
  grid: 'Grid',
  list: 'List',
  magazine: 'Magazine',
  minimal: 'Minimal',
  masonry: 'Masonry',
  split: 'Split',
  newspaper: 'Newspaper',
  mosaic: 'Mosaic',
  timeline: 'Timeline',
  classic: 'Classic',
  centered: 'Centered',
  'split-header': 'Split Header',
};

/** `centered`'s thumb wants its bars/images centered rather than left-aligned. */
const CENTER_THUMBS = new Set(['centered']);

function renderThumb(group: 'listing' | 'post', variant: string): React.ReactNode {
  const key = group === 'post' && variant === 'minimal' ? 'minimalPost' : variant;
  return THUMBS[key];
}

interface VariantTileProps {
  group: 'listing' | 'post';
  variant: string;
  selected: boolean;
  onSelect: (variant: string) => void;
}

function VariantTile({ group, variant, selected, onSelect }: VariantTileProps) {
  const label = LABELS[variant];
  const thumbClassName = 'nbp-vt-thumb' + (CENTER_THUMBS.has(variant) ? ' nbp-vt-center' : '');
  return (
    <button
      type="button"
      data-variant={variant}
      className={'nbp-variant-tile' + (selected ? ' selected' : '')}
      onClick={() => onSelect(variant)}
    >
      <span className={thumbClassName}>{renderThumb(group, variant)}</span>
      <span className="nbp-variant-label">{label}</span>
    </button>
  );
}

export interface VariantPickerProps {
  listingVariant?: ListingVariant;
  postVariant?: PostVariant;
  onChange: (patch: { listingVariant?: ListingVariant; postVariant?: PostVariant }) => void;
}

export function VariantPicker({ listingVariant, postVariant, onChange }: VariantPickerProps) {
  const selectedListing = listingVariant ?? 'grid';
  const selectedPost = postVariant ?? 'classic';

  return (
    <div className="nbp-variant-picker">
      <fieldset className="nbp-variant-group">
        <legend className="nbp-label">Listing layout</legend>
        <div className="nbp-variant-grid">
          {LISTING_VARIANTS.map((variant) => (
            <VariantTile
              key={`listing-${variant}`}
              group="listing"
              variant={variant}
              selected={variant === selectedListing}
              onSelect={(v) => onChange({ listingVariant: v as ListingVariant })}
            />
          ))}
        </div>
      </fieldset>

      <fieldset className="nbp-variant-group">
        <legend className="nbp-label">Post layout</legend>
        <div className="nbp-variant-grid">
          {POST_VARIANTS.map((variant) => (
            <VariantTile
              key={`post-${variant}`}
              group="post"
              variant={variant}
              selected={variant === selectedPost}
              onSelect={(v) => onChange({ postVariant: v as PostVariant })}
            />
          ))}
        </div>
      </fieldset>
    </div>
  );
}
