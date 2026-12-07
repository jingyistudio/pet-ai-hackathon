import { useEffect } from 'react';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import { Shell } from './components/Shell';
import { TabBar } from './components/TabBar';
import { AppStateProvider, useApp } from './lib/state';
import { hrefOf, navigate, useRoute, type Route } from './lib/router';
import { StartPage } from './pages/Start';
import { ProfilePage } from './pages/Profile';
import { QuizPage } from './pages/Quiz';
import { PersonaPage } from './pages/Persona';
import { TodayPage } from './pages/Today';
import { MapPage } from './pages/MapPage';
import { BoardPage } from './pages/Board';
import { MerchantConceptPage, VisitConceptPage } from './pages/Concepts';
import { WalkPage } from './pages/Walk';
import { ReportPage } from './pages/Report';
import { TripsPage } from './pages/Trips';
import { MePage } from './pages/Me';
import { AboutPage } from './pages/About';

/** 没建档也能看的页面。 */
const OPEN_PAGES: ReadonlyArray<Route['name']> = ['start', 'profile', 'quiz', 'about'];
const TAB_PAGES: ReadonlyArray<Route['name']> = ['today', 'map', 'trips', 'me'];

function Page({ route }: { route: Route }) {
  switch (route.name) {
    case 'start': return <StartPage />;
    case 'profile': return <ProfilePage />;
    case 'quiz': return <QuizPage />;
    case 'persona': return <PersonaPage />;
    case 'today': return <TodayPage />;
    case 'map': return <MapPage />;
    case 'board': return <BoardPage />;
    case 'visit': return <VisitConceptPage />;
    case 'merchant': return <MerchantConceptPage />;
    case 'walk': return <WalkPage routeId={route.routeId} />;
    case 'report': return <ReportPage walkId={route.walkId} />;
    case 'trips': return <TripsPage />;
    case 'me': return <MePage />;
    case 'about': return <AboutPage />;
  }
}

function Screens() {
  const route = useRoute();
  const { profile } = useApp();
  const blocked = !route || (!profile && !OPEN_PAGES.includes(route.name));

  useEffect(() => {
    if (blocked) navigate(profile ? { name: 'today' } : { name: 'start' });
  }, [blocked, profile]);

  if (!route || blocked) return null;
  return (
    <>
      <AnimatePresence mode="wait" initial={false}>
        <motion.main
          key={hrefOf(route)}
          className="flex min-h-0 flex-1 flex-col"
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -8 }}
          transition={{ duration: 0.22, ease: [0.23, 1, 0.32, 1] }}
        >
          <Page route={route} />
          {TAB_PAGES.includes(route.name) && <div className="h-[92px] shrink-0" aria-hidden="true" />}
        </motion.main>
      </AnimatePresence>
      {TAB_PAGES.includes(route.name) && <TabBar current={route.name} />}
    </>
  );
}

export function App() {
  return (
    <MotionConfig reducedMotion="user">
      <AppStateProvider>
        <Shell>
          <Screens />
        </Shell>
      </AppStateProvider>
    </MotionConfig>
  );
}
