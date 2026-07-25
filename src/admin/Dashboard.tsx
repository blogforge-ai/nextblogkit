'use client';

import { useEffect, useState } from 'react';
import { useAdminApi, getAdminPath } from './hooks';

interface DashboardStats {
  totalPosts: number;
  publishedPosts: number;
  draftPosts: number;
  totalMedia: number;
  totalCategories: number;
}

export function Dashboard() {
  const api = useAdminApi();
  const adminPath = getAdminPath();
  const [stats, setStats] = useState<DashboardStats>({
    totalPosts: 0,
    publishedPosts: 0,
    draftPosts: 0,
    totalMedia: 0,
    totalCategories: 0,
  });
  const [recentDrafts, setRecentDrafts] = useState<any[]>([]);
  const [recentPublished, setRecentPublished] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    async function loadDashboard() {
      try {
        const [allPosts, published, drafts, media, categories] = await Promise.all([
          api.get('/posts?limit=1'),
          api.get('/posts?status=published&limit=5'),
          api.get('/posts?status=draft&limit=5'),
          api.get('/media?limit=1'),
          api.get('/categories'),
        ]);

        setStats({
          totalPosts: allPosts.meta?.total || 0,
          publishedPosts: published.meta?.total || 0,
          draftPosts: drafts.meta?.total || 0,
          totalMedia: media.meta?.total || 0,
          totalCategories: Array.isArray(categories.data) ? categories.data.length : 0,
        });

        setRecentDrafts(drafts.data || []);
        setRecentPublished(published.data || []);
      } catch (err) {
        console.error('Dashboard load error:', err);
      } finally {
        setLoading(false);
      }
    }
    void loadDashboard();
  }, [api]);

  if (loading) {
    return <div className="nbp-loading">Loading dashboard...</div>;
  }

  return (
    <div className="nbp-dashboard">
      <h1 className="nbp-page-title">Dashboard</h1>

      {/* Stats Grid */}
      <div className="nbp-stats-grid">
        <div className="nbp-stat-card">
          <div className="nbp-stat-number">{stats.totalPosts}</div>
          <div className="nbp-stat-label">Total Posts</div>
        </div>
        <div className="nbp-stat-card">
          <div className="nbp-stat-number">{stats.publishedPosts}</div>
          <div className="nbp-stat-label">Published</div>
        </div>
        <div className="nbp-stat-card">
          <div className="nbp-stat-number">{stats.draftPosts}</div>
          <div className="nbp-stat-label">Drafts</div>
        </div>
        <div className="nbp-stat-card">
          <div className="nbp-stat-number">{stats.totalMedia}</div>
          <div className="nbp-stat-label">Media Files</div>
        </div>
        <div className="nbp-stat-card">
          <div className="nbp-stat-number">{stats.totalCategories}</div>
          <div className="nbp-stat-label">Categories</div>
        </div>
      </div>

      <div className="nbp-dashboard-grid">
        {/* Recent Drafts */}
        <div className="nbp-dashboard-section">
          <h2 className="nbp-section-title">Recent Drafts</h2>
          {recentDrafts.length === 0 ? (
            <p className="nbp-empty-state">No drafts yet</p>
          ) : (
            <ul className="nbp-post-list-simple">
              {recentDrafts.map((post: any) => (
                <li key={post._id}>
                  <a href={`${adminPath}/${post._id}/edit`} className="nbp-post-link">
                    <span className="nbp-post-link-title">{post.title}</span>
                    <span className="nbp-post-link-date">
                      {new Date(post.updatedAt).toLocaleDateString()}
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Recent Published */}
        <div className="nbp-dashboard-section">
          <h2 className="nbp-section-title">Recently Published</h2>
          {recentPublished.length === 0 ? (
            <p className="nbp-empty-state">No published posts yet</p>
          ) : (
            <ul className="nbp-post-list-simple">
              {recentPublished.map((post: any) => (
                <li key={post._id}>
                  <a href={`${adminPath}/${post._id}/edit`} className="nbp-post-link">
                    <span className="nbp-post-link-title">{post.title}</span>
                    <span className="nbp-post-link-date">
                      {new Date(post.publishedAt || post.createdAt).toLocaleDateString()}
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {/* Quick Actions */}
      <div className="nbp-quick-actions">
        <a href={`${adminPath}/new`} className="nbp-btn nbp-btn-primary">
          New Post
        </a>
        <a href={`${adminPath}/media`} className="nbp-btn nbp-btn-secondary">
          Media Library
        </a>
      </div>
    </div>
  );
}
