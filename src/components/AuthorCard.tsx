import React from 'react';

interface AuthorCardProps {
  author: {
    name: string;
    avatar?: string;
    bio?: string;
    url?: string;
  };
  className?: string;
}

export function AuthorCard({ author, className = '' }: AuthorCardProps) {
  return (
    <div className={`nbp-author-card ${className}`}>
      {author.avatar && (
        <img src={author.avatar} alt={author.name} className="nbp-author-avatar" />
      )}
      <div className="nbp-author-info">
        <div className="nbp-author-name">
          {author.url ? (
            <a href={author.url} target="_blank" rel="noopener noreferrer">
              {author.name}
            </a>
          ) : (
            author.name
          )}
        </div>
        {author.bio && <p className="nbp-author-bio">{author.bio}</p>}
      </div>
    </div>
  );
}
