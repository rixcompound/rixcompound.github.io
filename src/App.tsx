/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useState, useEffect } from 'react';
import Navigation from './components/Navigation';
import WebsiteBackground from './components/WebsiteBackground';
import Hero from './components/Hero';
import RiderRequirements from './components/RiderRequirements';
import Track from './components/Track';
import PricingCalculator from './components/PricingCalculator';
import EventsGallery from './components/EventsGallery';
import AboutContact from './components/AboutContact';
import AdminPanel from './components/AdminPanel';

// Custom navigation emitter helper
export function navigateTo(page: 'home' | 'admin') {
  window.dispatchEvent(new CustomEvent('navigate', { detail: { page } }));
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

export default function App() {
  const [currentPage, setCurrentPage] = useState<'home' | 'admin'>('home');

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const pageParam = params.get('page');

    if (pageParam === 'admin') {
      setCurrentPage('admin');
    }

    // Custom router event listener
    const handleNavigate = (e: Event) => {
      const customEvent = e as CustomEvent;
      if (customEvent.detail?.page === 'admin') {
        setCurrentPage('admin');
      } else if (customEvent.detail?.page === 'home') {
        setCurrentPage('home');
      }
    };
    window.addEventListener('navigate', handleNavigate);
    return () => window.removeEventListener('navigate', handleNavigate);
  }, []);

  return (
    <div id="appRoot" className="min-h-screen bg-zinc-950 text-white flex flex-col relative font-sans antialiased selection:bg-brand selection:text-white">
      {/* Dynamic Website Background featuring all 19 photos from Google Drive */}
      <WebsiteBackground />

      {/* Redesigned Header Menu */}
      {currentPage !== 'admin' && <Navigation />}

      {/* Main content flow */}
      <main className="flex-1 w-full flex flex-col relative z-10">
        {currentPage === 'home' && (
          <>
            <Hero />
            <PricingCalculator />
            <Track />
            <RiderRequirements />
            <EventsGallery />
            <AboutContact />
          </>
        )}

        {currentPage === 'admin' && (
          <AdminPanel />
        )}
      </main>
    </div>
  );
}
