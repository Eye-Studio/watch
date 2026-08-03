import { Box } from '@mui/material';

export interface FlyingReaction {
  id: string;
  reaction: string;
  left: number;
}

export const RoomReactions = ({ items }: { items: FlyingReaction[] }) => <Box className="room-reactions-overlay" sx={{ position: 'absolute', inset: 0, zIndex: 2147483647, pointerEvents: 'none', overflow: 'hidden', transform: 'translateZ(0)', '@keyframes reaction-flight': { '0%': { transform: 'translate(-50%, 20px) scale(.65)', opacity: 0 }, '12%': { opacity: 1 }, '70%': { opacity: .92 }, '100%': { transform: 'translate(-50%, -46vh) scale(1.35) rotate(8deg)', opacity: 0 } } }}>
  {items.map((item) => <Box key={item.id} sx={{ position: 'absolute', left: `${item.left}%`, bottom: 76, fontSize: { xs: 34, sm: 42 }, filter: 'drop-shadow(0 8px 14px rgba(0,0,0,.45))', animation: 'reaction-flight 2.8s cubic-bezier(.18,.72,.28,1) forwards' }}>{item.reaction}</Box>)}
</Box>;
