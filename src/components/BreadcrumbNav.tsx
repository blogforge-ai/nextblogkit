import React from 'react';

interface BreadcrumbItem {
  label: string;
  href?: string;
}

interface BreadcrumbNavProps {
  items: BreadcrumbItem[];
  className?: string;
}

export function BreadcrumbNav({ items, className = '' }: BreadcrumbNavProps) {
  return (
    <nav className={`nbp-breadcrumb ${className}`} aria-label="Breadcrumb">
      <ol className="nbp-breadcrumb-list">
        {items.map((item, idx) => (
          <li key={idx} className="nbp-breadcrumb-item">
            {idx > 0 && <span className="nbp-breadcrumb-sep">/</span>}
            {item.href ? (
              <a href={item.href} className="nbp-breadcrumb-link">
                {item.label}
              </a>
            ) : (
              <span className="nbp-breadcrumb-current">{item.label}</span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}
