import VideoCard from '@/features/video/components/VideoCard'
import { videoSelectionKey } from '@/store'

// javCode fills in the work's code for videos listed inside a JAV detail.
export default function VideoGrid({ videos, selectedIds, onToggleSelect, javCode, ...actions }) {
  return (
    <div
      className="grid gap-4"
      style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(15rem, 1fr))' }}
    >
      {videos.map((v) => (
        <VideoCard
          key={videoSelectionKey(v)}
          video={javCode && !v.jav ? { ...v, jav: { code: javCode } } : v}
          checked={selectedIds.has(videoSelectionKey(v))}
          onToggle={onToggleSelect}
          {...actions}
        />
      ))}
    </div>
  )
}
